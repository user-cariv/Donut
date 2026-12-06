using System;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

namespace DonutBlocker.Services;

/// <summary>
/// A tiny local DNS server on 127.0.0.1:53 (and ::1). Blocked names get a dead-end answer,
/// everything else is forwarded to your real DNS servers.
/// </summary>
public sealed class DnsServer : IDisposable
{
    private readonly BlockEngine _engine;
    private readonly UpstreamResolver _upstream;
    private UdpClient? _v4;
    private UdpClient? _v6;
    private CancellationTokenSource? _cts;

    /// <summary>Raised for every question: (domain, wasBlocked). Called from worker threads.</summary>
    public event Action<string, bool>? QueryHandled;

    public DnsServer(BlockEngine engine, UpstreamResolver upstream)
    {
        _engine = engine;
        _upstream = upstream;
    }

    public bool Start(out string error)
    {
        error = "";
        try
        {
            _v4 = new UdpClient(new IPEndPoint(IPAddress.Loopback, 53));
            DisableConnReset(_v4);
        }
        catch (Exception ex)
        {
            error = "Port 53 is already used by another program (" + ex.Message + ").";
            _v4?.Dispose();
            _v4 = null;
            return false;
        }

        try
        {
            _v6 = new UdpClient(new IPEndPoint(IPAddress.IPv6Loopback, 53));
            DisableConnReset(_v6);
        }
        catch
        {
            _v6?.Dispose();
            _v6 = null;                                   // IPv6 is optional
        }

        _cts = new CancellationTokenSource();
        _ = Loop(_v4, _cts.Token);
        if (_v6 != null) _ = Loop(_v6, _cts.Token);
        return true;
    }

    // Windows reports ICMP "port unreachable" as an error on the next receive; turn that off.
    private static void DisableConnReset(UdpClient client)
    {
        try { client.Client.IOControl(-1744830452, new byte[] { 0 }, null); } catch { }
    }

    private async Task Loop(UdpClient client, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            UdpReceiveResult packet;
            try
            {
                packet = await client.ReceiveAsync(ct);
            }
            catch (OperationCanceledException) { break; }
            catch (ObjectDisposedException) { break; }
            catch (SocketException)
            {
                await Task.Delay(50);
                continue;
            }
            catch
            {
                await Task.Delay(50);
                continue;
            }

            var data = packet.Buffer;
            var remote = packet.RemoteEndPoint;
            _ = Task.Run(() => Handle(client, data, remote));
        }
    }

    private async Task Handle(UdpClient client, byte[] request, IPEndPoint remote)
    {
        try
        {
            if (!DnsPacket.TryParseQuestion(request, out var q)) return;

            bool blocked = _engine.IsBlocked(q.Name);
            byte[]? response = blocked
                ? DnsPacket.BuildBlocked(request, q)
                : await _upstream.ForwardAsync(request);

            QueryHandled?.Invoke(q.Name, blocked);

            if (response != null)
                await client.SendAsync(response, response.Length, remote);
        }
        catch
        {
            // a single bad packet must never stop the server
        }
    }

    public void Dispose()
    {
        try { _cts?.Cancel(); } catch { }
        try { _v4?.Dispose(); } catch { }
        try { _v6?.Dispose(); } catch { }
        _v4 = null;
        _v6 = null;
    }
}
