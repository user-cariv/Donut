using System;
using System.Text;

namespace DonutBlocker.Services;

public readonly record struct DnsQuestion(string Name, ushort Type, int EndOffset);

/// <summary>Just enough DNS wire format to read a question and build a "blocked" answer.</summary>
public static class DnsPacket
{
    public static bool TryParseQuestion(byte[] p, out DnsQuestion question)
    {
        question = default;
        if (p.Length < 17) return false;
        if ((p[2] & 0x80) != 0) return false;            // already a response
        int qdCount = (p[4] << 8) | p[5];
        if (qdCount < 1) return false;

        int pos = 12;
        var sb = new StringBuilder();
        while (true)
        {
            if (pos >= p.Length) return false;
            int len = p[pos++];
            if (len == 0) break;
            if ((len & 0xC0) != 0) return false;          // compression is not valid in a question
            if (pos + len > p.Length) return false;
            if (sb.Length > 0) sb.Append('.');
            sb.Append(Encoding.ASCII.GetString(p, pos, len));
            pos += len;
        }
        if (pos + 4 > p.Length) return false;

        ushort type = (ushort)((p[pos] << 8) | p[pos + 1]);
        question = new DnsQuestion(sb.ToString().ToLowerInvariant(), type, pos + 4);
        return true;
    }

    /// <summary>
    /// Answer for a blocked name: 0.0.0.0 for A, :: for AAAA, and an empty (NOERROR) answer for
    /// every other type so apps give up quickly instead of retrying.
    /// </summary>
    public static byte[] BuildBlocked(byte[] request, DnsQuestion q)
    {
        bool a = q.Type == 1;
        bool aaaa = q.Type == 28;
        int answerLength = a ? 16 : aaaa ? 28 : 0;

        var r = new byte[q.EndOffset + answerLength];
        Array.Copy(request, r, q.EndOffset);              // header + question

        r[2] = (byte)(0x80 | (request[2] & 0x01));        // response, keep "recursion desired"
        r[3] = 0x80;                                      // recursion available, no error
        r[6] = 0;
        r[7] = (byte)((a || aaaa) ? 1 : 0);               // answer count
        r[8] = 0; r[9] = 0;                               // authority
        r[10] = 0; r[11] = 0;                             // additional

        if (a || aaaa)
        {
            int o = q.EndOffset;
            r[o++] = 0xC0; r[o++] = 0x0C;                 // name: pointer to the question
            r[o++] = 0; r[o++] = (byte)q.Type;            // type
            r[o++] = 0; r[o++] = 1;                       // class IN
            r[o++] = 0; r[o++] = 0; r[o++] = 0; r[o++] = 60; // TTL 60 s
            r[o++] = 0; r[o++] = (byte)(a ? 4 : 16);      // data length; the address bytes stay 0
        }
        return r;
    }
}
