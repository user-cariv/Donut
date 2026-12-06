using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

namespace DonutBlocker.Services;

/// <summary>Forwards allowed DNS questions to your real DNS servers and returns their answer untouched.</summary>
public sealed class UpstreamResolver
{
    private volatile IPAddress[] _servers = Array.Empty<IPAddress>();

    public void SetServers(IEnumerable<IPAddress> servers) => _servers = servers.ToArray();

    public async Task<byte[]?> ForwardAsync(byte[] request)
    {
        if (!DnsPacket.TryParseQuestion(request, out var question)) return null;

        foreach (var server in _servers)
        {
            try
            {
                using var udp = new UdpClient(server.AddressFamily);
                udp.Connect(new IPEndPoint(server, 53));        // a connected socket only accepts replies from that server
                using var cts = new CancellationTokenSource(2500);
                await udp.SendAsync(request.AsMemory(), cts.Token);
                var result = await udp.ReceiveAsync(cts.Token);
                if (IsMatchingReply(request, result.Buffer, question)) return result.Buffer;
            }
            catch
            {
                // try the next server
            }
        }
        return null;
    }

    // Accept only a reply that has our transaction ID, is a response, and repeats our question.
    private static bool IsMatchingReply(byte[] request, byte[] reply, DnsQuestion question)
    {
        if (reply.Length < question.EndOffset) return false;
        if (reply[0] != request[0] || reply[1] != request[1]) return false;
        if ((reply[2] & 0x80) == 0) return false;
        int len = question.EndOffset - 12;
        return reply.AsSpan(12, len).SequenceEqual(request.AsSpan(12, len));
    }
}
