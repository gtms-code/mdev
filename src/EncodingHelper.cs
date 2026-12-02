using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace MDev
{
    public sealed class TextDocumentData
    {
        public string Content { get; set; }
        public string EncodingName { get; set; }
        public string LineEnding { get; set; }
        public bool HasMixedLineEndings { get; set; }
        public string FilePath { get; set; }
        public DateTime DiskLastWriteUtc { get; set; }
        public string DiskByteHash { get; set; }
    }

    public static class EncodingHelper
    {
        public const string ENC_UTF8 = "UTF-8";
        public const string ENC_UTF8_BOM = "UTF-8 (BOM)";
        public const string ENC_UTF16_LE = "UTF-16 LE";
        public const string ENC_UTF16_BE = "UTF-16 BE";
        public const string ENC_UTF16_LE_NOBOM = "UTF-16 LE (BOMなし)";
        public const string ENC_UTF16_BE_NOBOM = "UTF-16 BE (BOMなし)";
        public const string ENC_SJIS = "Shift-JIS";
        public const string ENC_EUCJP = "EUC-JP";

        public const string EOL_CRLF = "CRLF";
        public const string EOL_LF = "LF";
        public const string EOL_CR = "CR";

        public static Encoding GetEncodingByName(string name)
        {
            string norm = NormalizeEncodingName(name);
            if (norm == ENC_UTF8_BOM)
            {
                return new UTF8Encoding(true);
            }
            if (norm == ENC_UTF16_LE)
            {
                return new UnicodeEncoding(false, true);
            }
            if (norm == ENC_UTF16_BE)
            {
                return new UnicodeEncoding(true, true);
            }
            if (norm == ENC_UTF16_LE_NOBOM)
            {
                return new UnicodeEncoding(false, false);
            }
            if (norm == ENC_UTF16_BE_NOBOM)
            {
                return new UnicodeEncoding(true, false);
            }
            if (norm == ENC_SJIS)
            {
                return Encoding.GetEncoding(932);
            }
            if (norm == ENC_EUCJP)
            {
                return Encoding.GetEncoding(51932);
            }
            return new UTF8Encoding(false);
        }

        public static Encoding GetStrictEncodingByName(string name)
        {
            string norm = NormalizeEncodingName(name);
            if (norm == ENC_UTF8_BOM)
            {
                return new UTF8Encoding(true, true);
            }
            if (norm == ENC_UTF16_LE)
            {
                return new UnicodeEncoding(false, true, true);
            }
            if (norm == ENC_UTF16_BE)
            {
                return new UnicodeEncoding(true, true, true);
            }
            if (norm == ENC_UTF16_LE_NOBOM)
            {
                return new UnicodeEncoding(false, false, true);
            }
            if (norm == ENC_UTF16_BE_NOBOM)
            {
                return new UnicodeEncoding(true, false, true);
            }
            if (norm == ENC_SJIS)
            {
                return Encoding.GetEncoding(932, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
            }
            if (norm == ENC_EUCJP)
            {
                return Encoding.GetEncoding(51932, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
            }
            return new UTF8Encoding(false, true);
        }

        public static string NormalizeEncodingName(string name)
        {
            if (string.IsNullOrEmpty(name)) return ENC_UTF8;
            if (string.Equals(name, ENC_UTF8_BOM, StringComparison.OrdinalIgnoreCase)) return ENC_UTF8_BOM;
            if (string.Equals(name, ENC_UTF16_LE_NOBOM, StringComparison.OrdinalIgnoreCase)) return ENC_UTF16_LE_NOBOM;
            if (string.Equals(name, ENC_UTF16_BE_NOBOM, StringComparison.OrdinalIgnoreCase)) return ENC_UTF16_BE_NOBOM;
            if (string.Equals(name, ENC_UTF16_LE, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(name, "UTF-16", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(name, "UTF-16LE", StringComparison.OrdinalIgnoreCase)) return ENC_UTF16_LE;
            if (string.Equals(name, ENC_UTF16_BE, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(name, "UTF-16BE", StringComparison.OrdinalIgnoreCase)) return ENC_UTF16_BE;
            if (string.Equals(name, ENC_SJIS, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(name, "Shift_JIS", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(name, "CP932", StringComparison.OrdinalIgnoreCase)) return ENC_SJIS;
            if (string.Equals(name, ENC_EUCJP, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(name, "EUC_JP", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(name, "CP51932", StringComparison.OrdinalIgnoreCase)) return ENC_EUCJP;
            return ENC_UTF8;
        }

        public static string NormalizeLineEndingName(string eol)
        {
            if (string.Equals(eol, EOL_LF, StringComparison.OrdinalIgnoreCase)) return EOL_LF;
            if (string.Equals(eol, EOL_CR, StringComparison.OrdinalIgnoreCase)) return EOL_CR;
            return EOL_CRLF;
        }

        public static string DetectEncoding(byte[] bytes)
        {
            if (bytes == null || bytes.Length == 0)
            {
                return ENC_UTF8;
            }

            // 1. Check UTF-8 BOM (EF BB BF)
            if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
            {
                return ENC_UTF8_BOM;
            }

            // 2. Check UTF-32 BOMs before UTF-16 LE BOM (FF FE 00 00 vs FF FE)
            if (bytes.Length >= 4 &&
                ((bytes[0] == 0xFF && bytes[1] == 0xFE && bytes[2] == 0x00 && bytes[3] == 0x00) ||
                 (bytes[0] == 0x00 && bytes[1] == 0x00 && bytes[2] == 0xFE && bytes[3] == 0xFF)))
            {
                throw new InvalidDataException("UTF-32 エンコーディング、またはバイナリデータはサポートされていません。");
            }

            // 3. Check UTF-16 LE BOM (FF FE) and UTF-16 BE BOM (FE FF)
            if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
            {
                return ENC_UTF16_LE;
            }
            if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF)
            {
                return ENC_UTF16_BE;
            }

            // 4. Check for NUL (0x00) bytes -> Heuristic BOM-less UTF-16 detection vs binary rejection
            bool hasNullByte = false;
            for (int i = 0; i < bytes.Length; i++)
            {
                if (bytes[i] == 0x00)
                {
                    hasNullByte = true;
                    break;
                }
            }

            if (hasNullByte)
            {
                string detectedUtf16NoBom = TryDetectBomlessUtf16(bytes);
                if (detectedUtf16NoBom != null)
                {
                    return detectedUtf16NoBom;
                }
                throw new InvalidDataException("NULバイト（0x00）を含むバイナリファイル、または未対応の文字コードのため、破損防止のため読み込みを中止しました。");
            }

            // 5. Pure ASCII check -> default to UTF-8
            bool allAscii = true;
            for (int i = 0; i < bytes.Length; i++)
            {
                if (bytes[i] >= 0x80)
                {
                    allAscii = false;
                    break;
                }
            }
            if (allAscii)
            {
                return ENC_UTF8;
            }

            // 6. Strict UTF-8 check
            if (IsValidEncoding(bytes, new UTF8Encoding(false, true)))
            {
                return ENC_UTF8;
            }

            // 7. Compare Shift-JIS vs EUC-JP byte patterns
            int sjisScore = ScoreShiftJis(bytes);
            int eucScore = ScoreEucJp(bytes);

            if (eucScore > sjisScore)
            {
                return ENC_EUCJP;
            }
            return ENC_SJIS;
        }

        private static string TryDetectBomlessUtf16(byte[] bytes)
        {
            if (bytes.Length < 2 || (bytes.Length % 2) != 0)
            {
                return null;
            }

            int evenNulls = 0;
            int oddNulls = 0;
            int pairs = bytes.Length / 2;
            for (int i = 0; i < bytes.Length; i += 2)
            {
                if (bytes[i] == 0x00) evenNulls++;
                if (bytes[i + 1] == 0x00) oddNulls++;
            }

            // BOM-less UTF-16 LE typically has many 0x00 at odd indices (ASCII chars) and zero U+0000 code units
            if (oddNulls > pairs / 4 && evenNulls == 0)
            {
                Encoding strictLe = new UnicodeEncoding(false, false, true);
                if (IsValidDecodedTextWithoutNullChar(bytes, strictLe))
                {
                    return ENC_UTF16_LE_NOBOM;
                }
            }
            if (evenNulls > pairs / 4 && oddNulls == 0)
            {
                Encoding strictBe = new UnicodeEncoding(true, false, true);
                if (IsValidDecodedTextWithoutNullChar(bytes, strictBe))
                {
                    return ENC_UTF16_BE_NOBOM;
                }
            }

            return null;
        }

        private static bool IsValidDecodedTextWithoutNullChar(byte[] bytes, Encoding strictEnc)
        {
            try
            {
                string s = strictEnc.GetString(bytes);
                return s.IndexOf('\0') == -1;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsValidEncoding(byte[] bytes, Encoding strictEncoding)
        {
            try
            {
                strictEncoding.GetCharCount(bytes);
                return true;
            }
            catch (DecoderFallbackException)
            {
                return false;
            }
        }

        public static bool HasUnrepresentableCharacters(string content, string encodingName, out int unrepresentableCount, out string samplePreview)
        {
            unrepresentableCount = 0;
            samplePreview = string.Empty;

            if (string.IsNullOrEmpty(content))
            {
                return false;
            }

            string norm = NormalizeEncodingName(encodingName);
            // UTF-8 and UTF-16 (with or without BOM) can represent all valid Unicode scalar values
            if (norm == ENC_UTF8 || norm == ENC_UTF8_BOM ||
                norm == ENC_UTF16_LE || norm == ENC_UTF16_BE ||
                norm == ENC_UTF16_LE_NOBOM || norm == ENC_UTF16_BE_NOBOM)
            {
                return false;
            }

            Encoding strictEnc = GetStrictEncodingByName(norm);
            try
            {
                byte[] encoded = strictEnc.GetBytes(content);
                string roundTrip = strictEnc.GetString(encoded);
                if (string.Equals(roundTrip, content, StringComparison.Ordinal))
                {
                    return false;
                }
            }
            catch (EncoderFallbackException)
            {
                // Fall through to enumerate unrepresentable scalar elements
            }

            List<string> samples = new List<string>();
            for (int i = 0; i < content.Length; i++)
            {
                string element;
                if (char.IsHighSurrogate(content[i]) && i + 1 < content.Length && char.IsLowSurrogate(content[i + 1]))
                {
                    element = content.Substring(i, 2);
                    i++;
                }
                else
                {
                    element = content.Substring(i, 1);
                }

                bool ok = false;
                try
                {
                    byte[] b = strictEnc.GetBytes(element);
                    string rt = strictEnc.GetString(b);
                    ok = string.Equals(rt, element, StringComparison.Ordinal);
                }
                catch
                {
                    ok = false;
                }

                if (!ok)
                {
                    unrepresentableCount++;
                    if (samples.Count < 5 && !samples.Contains(element))
                    {
                        samples.Add(element);
                    }
                }
            }

            samplePreview = string.Join(", ", samples.ToArray());
            return unrepresentableCount > 0;
        }

        private static int ScoreShiftJis(byte[] bytes)
        {
            int score = 0;
            int i = 0;
            while (i < bytes.Length)
            {
                byte b = bytes[i];
                if (b < 0x80)
                {
                    i++;
                }
                else if (b >= 0xA1 && b <= 0xDF)
                {
                    score += 1;
                    i++;
                }
                else if (((b >= 0x81 && b <= 0x9F) || (b >= 0xE0 && b <= 0xFC)) && i + 1 < bytes.Length)
                {
                    byte b2 = bytes[i + 1];
                    if ((b2 >= 0x40 && b2 <= 0x7E) || (b2 >= 0x80 && b2 <= 0xFC))
                    {
                        score += (b >= 0x81 && b <= 0x9F) ? 5 : 3;
                        i += 2;
                    }
                    else
                    {
                        score -= 10;
                        i++;
                    }
                }
                else
                {
                    score -= 10;
                    i++;
                }
            }
            return score;
        }

        private static int ScoreEucJp(byte[] bytes)
        {
            int score = 0;
            int i = 0;
            while (i < bytes.Length)
            {
                byte b = bytes[i];
                if (b < 0x80)
                {
                    i++;
                }
                else if (b >= 0xA1 && b <= 0xFE && i + 1 < bytes.Length)
                {
                    byte b2 = bytes[i + 1];
                    if (b2 >= 0xA1 && b2 <= 0xFE)
                    {
                        score += (b == 0xA4 || b == 0xA5 || b == 0xA1) ? 5 : 3;
                        i += 2;
                    }
                    else
                    {
                        score -= 10;
                        i++;
                    }
                }
                else if (b == 0x8E && i + 1 < bytes.Length && bytes[i + 1] >= 0xA1 && bytes[i + 1] <= 0xDF)
                {
                    score += 2;
                    i += 2;
                }
                else if (b == 0x8F && i + 2 < bytes.Length &&
                         bytes[i + 1] >= 0xA1 && bytes[i + 1] <= 0xFE &&
                         bytes[i + 2] >= 0xA1 && bytes[i + 2] <= 0xFE)
                {
                    score += 2;
                    i += 3;
                }
                else
                {
                    score -= 15;
                    i++;
                }
            }
            return score;
        }

        public static string DetectLineEnding(string rawText, out bool hasMixed)
        {
            hasMixed = false;
            if (string.IsNullOrEmpty(rawText))
            {
                return EOL_CRLF;
            }

            int crlfCount = 0;
            int lfCount = 0;
            int crCount = 0;

            for (int i = 0; i < rawText.Length; i++)
            {
                char c = rawText[i];
                if (c == '\r')
                {
                    if (i + 1 < rawText.Length && rawText[i + 1] == '\n')
                    {
                        crlfCount++;
                        i++;
                    }
                    else
                    {
                        crCount++;
                    }
                }
                else if (c == '\n')
                {
                    lfCount++;
                }
            }

            int kindsPresent = (crlfCount > 0 ? 1 : 0) + (lfCount > 0 ? 1 : 0) + (crCount > 0 ? 1 : 0);
            hasMixed = kindsPresent > 1;

            if (kindsPresent == 0)
            {
                return EOL_CRLF;
            }
            if (lfCount > crlfCount && lfCount >= crCount)
            {
                return EOL_LF;
            }
            if (crCount > crlfCount && crCount > lfCount)
            {
                return EOL_CR;
            }
            return EOL_CRLF;
        }

        public static string DetectLineEnding(string rawText)
        {
            bool dummy;
            return DetectLineEnding(rawText, out dummy);
        }

        public static string NormalizeToLf(string text)
        {
            if (string.IsNullOrEmpty(text))
            {
                return string.Empty;
            }
            return text.Replace("\r\n", "\n").Replace("\r", "\n");
        }

        public static string ApplyLineEnding(string text, string lineEnding)
        {
            string normalized = NormalizeToLf(text);
            string target = NormalizeLineEndingName(lineEnding);
            if (target == EOL_LF)
            {
                return normalized;
            }
            if (target == EOL_CR)
            {
                return normalized.Replace("\n", "\r");
            }
            return normalized.Replace("\n", "\r\n");
        }

        public static string ComputeBytesHash(byte[] bytes)
        {
            if (bytes == null) return string.Empty;
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(bytes);
                return BitConverter.ToString(hash).Replace("-", "");
            }
        }

        public static string ComputeFileHashSafe(string filePath)
        {
            if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath))
            {
                return null;
            }
            byte[] bytes = File.ReadAllBytes(filePath);
            return ComputeBytesHash(bytes);
        }

        public static TextDocumentData ReadFile(string filePath, string forcedEncodingName)
        {
            byte[] bytes = File.ReadAllBytes(filePath);
            DateTime lastWriteUtc = File.GetLastWriteTimeUtc(filePath);
            string byteHash = ComputeBytesHash(bytes);

            string encName = string.IsNullOrEmpty(forcedEncodingName)
                ? DetectEncoding(bytes)
                : NormalizeEncodingName(forcedEncodingName);

            Encoding encoding = GetEncodingByName(encName);
            string decoded;

            // Strip BOM if present
            if ((encName == ENC_UTF8 || encName == ENC_UTF8_BOM) &&
                bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
            {
                decoded = encoding.GetString(bytes, 3, bytes.Length - 3);
            }
            else if (encName == ENC_UTF16_LE && bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
            {
                decoded = encoding.GetString(bytes, 2, bytes.Length - 2);
            }
            else if (encName == ENC_UTF16_BE && bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF)
            {
                decoded = encoding.GetString(bytes, 2, bytes.Length - 2);
            }
            else
            {
                decoded = encoding.GetString(bytes);
                if (decoded.Length > 0 && decoded[0] == '\uFEFF')
                {
                    decoded = decoded.Substring(1);
                }
            }

            bool mixed;
            string eol = DetectLineEnding(decoded, out mixed);
            string normalized = NormalizeToLf(decoded);

            TextDocumentData doc = new TextDocumentData();
            doc.Content = normalized;
            doc.EncodingName = encName;
            doc.LineEnding = eol;
            doc.HasMixedLineEndings = mixed;
            doc.FilePath = filePath;
            doc.DiskLastWriteUtc = lastWriteUtc;
            doc.DiskByteHash = byteHash;
            return doc;
        }

        public static string WriteFile(string filePath, string content, string encodingName, string lineEnding)
        {
            string normalizedEnc = NormalizeEncodingName(encodingName);
            string normalizedEol = NormalizeLineEndingName(lineEnding);
            string textWithEol = ApplyLineEnding(content ?? string.Empty, normalizedEol);

            Encoding encoding = GetEncodingByName(normalizedEnc);
            byte[] bodyBytes = encoding.GetBytes(textWithEol);
            byte[] preamble = encoding.GetPreamble();
            byte[] finalBytes;

            if (preamble != null && preamble.Length > 0)
            {
                finalBytes = new byte[preamble.Length + bodyBytes.Length];
                Buffer.BlockCopy(preamble, 0, finalBytes, 0, preamble.Length);
                Buffer.BlockCopy(bodyBytes, 0, finalBytes, preamble.Length, bodyBytes.Length);
            }
            else
            {
                finalBytes = bodyBytes;
            }

            File.WriteAllBytes(filePath, finalBytes);
            return ComputeBytesHash(finalBytes);
        }
    }
}
