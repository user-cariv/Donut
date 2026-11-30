using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using DonutBoost.Models;

namespace DonutBoost.Engine;

public class NetworkBondingManager : IDisposable
{
    private readonly ConcurrentDictionary<string, HttpClient> _clientPool = new();
    private readonly List<NetworkAdapterInfo> _adapters = new();
    private readonly Dictionary<string, NetworkAdapterInfo> _knownAdapters = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _lock = new();
    private readonly Timer? _pollTimer;
    private readonly Timer? _speedTimer;
    private readonly object _trafficLock = new();
    private readonly Dictionary<string, (long Bytes, long Timestamp)> _trafficCounters = new();
    private readonly NetworkAddressChangedEventHandler _addressChangedHandler;
    private readonly NetworkAvailabilityChangedEventHandler _availabilityChangedHandler;

    // Debounce rapid-fire NetworkChange events during USB plug/unplug
    private long _lastRefreshRequestTick;
    private int _refreshInFlight;

    public BondingMode CurrentMode { get; private set; } = BondingMode.CombineAll;

    public IReadOnlyList<NetworkAdapterInfo> Adapters
    {
        get
        {
            lock (_lock)
            {
                return _adapters.ToList();
            }
        }
    }

    public event Action? AdaptersChanged;
    public event Action<IReadOnlyList<(NetworkAdapterInfo Adapter, double BytesPerSecond)>>? AdapterRatesUpdated;

    public NetworkBondingManager()
    {
        _addressChangedHandler = (_, _) => DebouncedRefreshAdapters();
        _availabilityChangedHandler = (_, _) => DebouncedRefreshAdapters();
        NetworkChange.NetworkAddressChanged += _addressChangedHandler;
        NetworkChange.NetworkAvailabilityChanged += _availabilityChangedHandler;
        RefreshAdapters();

        // Poll every 3 seconds (was 2s — reduced frequency to avoid WMI contention during USB changes)
        _pollTimer = new Timer(_ => DebouncedRefreshAdapters(), null, TimeSpan.FromSeconds(3), TimeSpan.FromSeconds(3));
        _speedTimer = new Timer(_ => RefreshAdapterRates(), null, TimeSpan.Zero, TimeSpan.FromSeconds(1));
    }

    /// <summary>
    /// Coalesces multiple rapid refresh requests (e.g. during USB plug/unplug)
    /// into a single background refresh, preventing UI thread stalls.
    /// </summary>
    private void DebouncedRefreshAdapters()
    {
        long now = Environment.TickCount64;
        long last = Interlocked.Read(ref _lastRefreshRequestTick);
        // Skip if another refresh happened less than 800ms ago
        if (now - last < 800) return;
        Interlocked.Exchange(ref _lastRefreshRequestTick, now);

        // Only allow one refresh in-flight at a time
        if (Interlocked.CompareExchange(ref _refreshInFlight, 1, 0) != 0) return;
        Task.Run(() =>
        {
            try { RefreshAdapters(); }
            catch { /* Network metadata may disappear while USB tethering changes. */ }
            finally { Interlocked.Exchange(ref _refreshInFlight, 0); }
        });
    }

    /// <summary>
    /// Reads per-adapter NIC receive counters using a snapshot cached from
    /// the last RefreshAdapters() call, avoiding a second heavy
    /// GetAllNetworkInterfaces() call every 500ms.
    /// </summary>
    private NetworkInterface[]? _cachedNics;
    private readonly object _nicCacheLock = new();

    private void RefreshAdapterRates()
    {
        try
        {
            // Use the NIC snapshot cached by RefreshAdapters() so this 500ms
            // timer never calls the expensive GetAllNetworkInterfaces().
            // If no cache exists yet, build one (first call before any refresh).
            NetworkInterface[] nics;
            lock (_nicCacheLock)
            {
                nics = _cachedNics ?? NetworkInterface.GetAllNetworkInterfaces();
            }

            var nicDict = nics
                .Where(n => n.OperationalStatus == OperationalStatus.Up &&
                            n.NetworkInterfaceType != NetworkInterfaceType.Loopback &&
                            n.NetworkInterfaceType != NetworkInterfaceType.Tunnel &&
                            !IsVirtualOrOverlayAdapter(n))
                .ToDictionary(n => n.Id, StringComparer.OrdinalIgnoreCase);

            var sample = new List<(NetworkAdapterInfo Adapter, double BytesPerSecond)>();
            lock (_trafficLock)
            {
                foreach (var adapter in Adapters)
                {
                    double rate = 0;
                    if (adapter.IsOnline && nicDict.TryGetValue(adapter.Id, out var nic))
                    {
                        try
                        {
                            // Windows exposes a per-adapter receive counter via
                            // GetIPStatistics. One unsupported adapter must not
                            // stop measurements for the others.
                            long current = nic.GetIPStatistics().BytesReceived;
                            long now = Stopwatch.GetTimestamp();
                            if (_trafficCounters.TryGetValue(adapter.Id, out var previous))
                            {
                                double elapsed = (now - previous.Timestamp) / (double)Stopwatch.Frequency;
                                if (elapsed > 0 && current >= previous.Bytes)
                                    rate = (current - previous.Bytes) / elapsed;
                            }
                            _trafficCounters[adapter.Id] = (current, now);
                        }
                        catch (NetworkInformationException) { _trafficCounters.Remove(adapter.Id); }
                    }

                    else _trafficCounters.Remove(adapter.Id);
                    sample.Add((adapter, rate));
                }
                AdapterRatesUpdated?.Invoke(sample);
            }
        }
        catch { }
    }

    public void SetMode(BondingMode mode)
    {
        lock (_lock)
        {
            CurrentMode = mode;
            foreach (var adapter in _knownAdapters.Values)
                adapter.IsEnabled = MatchesMode(adapter, mode);
            // Modes only control which adapters Donut's own downloader uses.
            // Leave Windows routes and interface metrics under Windows/user control.
        }
        AdaptersChanged?.Invoke();
    }

    private static bool MatchesMode(NetworkAdapterInfo adapter, BondingMode mode) => mode switch
    {
        BondingMode.CombineAll => true,
        BondingMode.WifiOnly => adapter.IsWifi && !adapter.IsMobilePhone,
        BondingMode.MobileDataOnly => adapter.IsMobilePhone,
        _ => false
    };

    public void SetAdapterEnabled(NetworkAdapterInfo adapter, bool enabled)
    {
        lock (_lock)
        {
            if (!_knownAdapters.TryGetValue(adapter.Id, out var known) || !ReferenceEquals(known, adapter)) return;
            CurrentMode = BondingMode.Custom;
            adapter.IsEnabled = enabled;
        }
        AdaptersChanged?.Invoke();
    }

    public void RefreshAdapters()
    {
        // Run the expensive WMI call OUTSIDE the lock so the UI thread
        // is never blocked waiting for _lock while GetAllNetworkInterfaces()
        // stalls during USB plug/unplug events.
        NetworkInterface[] allInterfaces;
        try
        {
            allInterfaces = NetworkInterface.GetAllNetworkInterfaces();
        }
        catch (NetworkInformationException)
        {
            return; // transient — adapter is mid-plug; next poll will catch it
        }

        // Cache the NIC array so RefreshAdapterRates (500ms timer) never
        // has to call GetAllNetworkInterfaces() independently.
        lock (_nicCacheLock)
        {
            _cachedNics = allInterfaces;
        }

        bool adaptersChanged = false;
        lock (_lock)
        {
            var detected = new List<NetworkAdapterInfo>();

            foreach (var nic in allInterfaces)
            {
                if (nic.OperationalStatus != OperationalStatus.Up) continue;
                if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                if (nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                if (IsVirtualOrOverlayAdapter(nic)) continue;

                var ipProps = nic.GetIPProperties();
                var ipv4 = ipProps.UnicastAddresses
                    .FirstOrDefault(a => a.Address.AddressFamily == AddressFamily.InterNetwork
                                         && !IPAddress.IsLoopback(a.Address));
                var ipv6 = ipProps.UnicastAddresses
                    .Where(a => a.Address.AddressFamily == AddressFamily.InterNetworkV6
                                && !a.Address.IsIPv6LinkLocal && !IPAddress.IsLoopback(a.Address))
                    .OrderByDescending(a => a.SuffixOrigin == SuffixOrigin.Random)
                    .FirstOrDefault();

                if (ipv4 == null && ipv6 == null) continue;

                var gateway = ipProps.GatewayAddresses
                    .FirstOrDefault(g => g.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.Any.Equals(g.Address))?.Address;

                int ifIndex = 0;
                int ipv6Index = 0;
                try
                {
                    var ipv4Props = ipProps.GetIPv4Properties();
                    if (ipv4Props != null)
                    {
                        ifIndex = ipv4Props.Index;
                    }
                }
                catch
                {
                    // If IPv4 properties query fails, ifIndex remains 0
                }
                if (ipv6 != null)
                {
                    try { ipv6Index = ipProps.GetIPv6Properties()?.Index ?? 0; }
                    catch (NetworkInformationException) { }
                }

                if (_knownAdapters.TryGetValue(nic.Id, out var existing))
                {
                    bool identityChanged = !existing.IsOnline || existing.Name != nic.Name ||
                        existing.Description != nic.Description || existing.InterfaceType != nic.NetworkInterfaceType;
                    bool metadataChanged = identityChanged || existing.InterfaceIndex != ifIndex ||
                        existing.IPv6InterfaceIndex != ipv6Index || !Equals(existing.LocalIp, ipv4?.Address) ||
                        !Equals(existing.LocalIPv6, ipv6?.Address) || !Equals(existing.GatewayIp, gateway) ||
                        existing.SpeedBitsPerSecond != nic.Speed;
                    // CRITICAL: Preserve existing instance so live download metrics and UI bindings never get severed!
                    existing.Name = nic.Name;
                    existing.Description = nic.Description;
                    existing.InterfaceIndex = ifIndex;
                    existing.InterfaceType = nic.NetworkInterfaceType;
                    existing.LocalIp = ipv4?.Address;
                    existing.IPv6InterfaceIndex = ipv6Index;
                    existing.LocalIPv6 = ipv6?.Address;
                    existing.GatewayIp = gateway;
                    existing.SpeedBitsPerSecond = nic.Speed;
                    existing.IsOnline = true;
                    if (identityChanged)
                        existing.PhoneDeviceName = DetectPhoneName(nic);
                    if (CurrentMode != BondingMode.Custom)
                        existing.IsEnabled = MatchesMode(existing, CurrentMode);
                    if (metadataChanged) existing.NotifyAdapterMetadataChanged();
                    adaptersChanged |= metadataChanged;
                    detected.Add(existing);
                }
                else
                {
                    var adapter = new NetworkAdapterInfo
                    {
                        Id = nic.Id,
                        Name = nic.Name,
                        Description = nic.Description,
                        InterfaceIndex = ifIndex,
                        InterfaceType = nic.NetworkInterfaceType,
                        LocalIp = ipv4?.Address,
                        IPv6InterfaceIndex = ipv6Index,
                        LocalIPv6 = ipv6?.Address,
                        GatewayIp = gateway,
                        SpeedBitsPerSecond = nic.Speed,
                        IsEnabled = true,
                        IsOnline = true
                    };

                    adapter.PhoneDeviceName = DetectPhoneName(nic);

                    adapter.IsEnabled = MatchesMode(adapter, CurrentMode);

                    detected.Add(adapter);
                    _knownAdapters.Add(nic.Id, adapter);
                }
            }

            foreach (var old in _adapters)
            {
                if (!detected.Any(d => d.Id == old.Id))
                {
                    old.IsOnline = false;
                    old.CurrentSpeedBps = 0;
                }
            }

            adaptersChanged |= detected.Count != _adapters.Count ||
                detected.Any(adapter => !_adapters.Contains(adapter));

            _adapters.Clear();
            _adapters.AddRange(detected);

        }
        if (adaptersChanged) AdaptersChanged?.Invoke();
    }

    private static string? DetectPhoneName(NetworkInterface nic) =>
        nic.NetworkInterfaceType is NetworkInterfaceType.Wireless80211 or NetworkInterfaceType.Wwanpp or NetworkInterfaceType.Wwanpp2
            ? null : UsbPhoneDisplayName.Find(nic.Id, NetworkAdapterInfo.LooksLikeMobileAdapter(nic.Name, nic.Description));

    private static bool IsVirtualOrOverlayAdapter(NetworkInterface nic)
    {
        string identity = $"{nic.Name} {nic.Description}";
        string[] virtualMarkers =
        {
            "vEthernet", "Hyper-V", "VMware", "VirtualBox", "Host-Only",
            "WSL", "Docker", "Container", "TAP-Windows", "Wintun", "net-merge", "Donut Boost Merge",
            "WireGuard", "ZeroTier", "OpenVPN", "VPN", "Wi-Fi Direct Virtual"
        };
        return virtualMarkers.Any(marker => identity.Contains(marker, StringComparison.OrdinalIgnoreCase));
    }

    public HttpClient GetOrCreateClient(NetworkAdapterInfo adapter) =>
        _clientPool.GetOrAdd(adapter.Id, _ => CreateBoundClient(adapter));

    internal const string DownloadUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

    internal HttpClient CreateBoundClient(NetworkAdapterInfo adapter, string? browserCookieHeader = null,
        AddressFamily? requiredFamily = null)
    {
        var handler = new SocketsHttpHandler
        {
            UseProxy = false, // CRITICAL: NEVER route direct downloads through local Game Boost proxy!
            Proxy = null,
            AllowAutoRedirect = browserCookieHeader is null,
            UseCookies = browserCookieHeader is null,
            ConnectCallback = async (context, cancellationToken) =>
            {
                var targets = await Dns.GetHostAddressesAsync(context.DnsEndPoint.Host, cancellationToken);
                // Prefer the Wi-Fi IPv6 route where available. Keep IPv4 as a
                // fallback and prefer it for tethering when both are available.
                var preferredFamily = adapter.IsWifi ? AddressFamily.InterNetworkV6 : AddressFamily.InterNetwork;
                var orderedTargets = targets.Where(ip => requiredFamily is null || ip.AddressFamily == requiredFamily)
                    .GroupBy(ip => ip.AddressFamily)
                    .OrderByDescending(group => group.Key == preferredFamily)
                    .SelectMany(group => group.Take(2));
                Exception? lastError = null;
                foreach (var target in orderedTargets)
                {
                    bool isIPv6 = target.AddressFamily == AddressFamily.InterNetworkV6;
                    var localIp = isIPv6 ? adapter.LocalIPv6 : adapter.LocalIp;
                    int ifIndex = isIPv6 ? adapter.IPv6InterfaceIndex : adapter.InterfaceIndex;
                    if (localIp == null || ifIndex <= 0) continue;

                    Socket? socket = null;
                    try
                    {
                        socket = CreateBoundSocket(localIp, ifIndex);
                        using var attempt = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                        attempt.CancelAfter(TimeSpan.FromSeconds(3));
                        await socket.ConnectAsync(target, context.DnsEndPoint.Port, attempt.Token);
                        return new NetworkStream(socket, ownsSocket: true);
                    }
                    catch (Exception ex) when (!cancellationToken.IsCancellationRequested &&
                        ex is SocketException or OperationCanceledException)
                    {
                        socket?.Dispose();
                        lastError = ex;
                    }
                    catch
                    {
                        socket?.Dispose();
                        throw;
                    }
                }
                throw new HttpRequestException($"Could not connect to {context.DnsEndPoint.Host} through {adapter.Name}.", lastError);
            },
            ConnectTimeout = TimeSpan.FromSeconds(10),
            // Closing a switched-off adapter's response must not drain it in the background.
            MaxResponseDrainSize = 0,
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            EnableMultipleHttp2Connections = true,
            MaxConnectionsPerServer = 24
        };

        var client = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromMinutes(10)
        };
        client.DefaultRequestHeaders.UserAgent.ParseAdd(DownloadUserAgent);
        if (browserCookieHeader is not null)
            client.DefaultRequestHeaders.TryAddWithoutValidation("Cookie", browserCookieHeader);
        return client;
    }

    internal static Socket CreateBoundSocket(IPAddress localIp, int interfaceIndex)
    {
        var socket = new Socket(localIp.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
        try
        {
            bool isIPv6 = localIp.AddressFamily == AddressFamily.InterNetworkV6;
            // Winsock expects the IPv4 index in network byte order and the IPv6 index in host order.
            socket.SetSocketOption(isIPv6 ? SocketOptionLevel.IPv6 : SocketOptionLevel.IP,
                (SocketOptionName)31, isIPv6 ? interfaceIndex : IPAddress.HostToNetworkOrder(interfaceIndex));
            socket.Bind(new IPEndPoint(localIp, 0));
            return socket;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    public List<NetworkAdapterInfo> GetActiveEnabledAdapters()
    {
        lock (_lock)
        {
            return _adapters.Where(a => a.IsEnabled && a.IsOnline && a.HasDownloadAddress)
                .OrderByDescending(a => a.IsWifi).ThenByDescending(a => a.GatewayIp is not null)
                .ThenBy(a => a.Id, StringComparer.Ordinal).ToList();
        }
    }

    internal void FlushDailyUsage()
    {
        NetworkAdapterInfo[] adapters;
        lock (_lock) adapters = _knownAdapters.Values.ToArray();
        foreach (var adapter in adapters)
            adapter.TransferDataLimit.FlushDailyUsage();
    }

    public void Dispose()
    {
        _pollTimer?.Dispose();
        _speedTimer?.Dispose();
        NetworkChange.NetworkAddressChanged -= _addressChangedHandler;
        NetworkChange.NetworkAvailabilityChanged -= _availabilityChangedHandler;
        foreach (var client in _clientPool.Values)
        {
            client.Dispose();
        }
        _clientPool.Clear();
    }
}
