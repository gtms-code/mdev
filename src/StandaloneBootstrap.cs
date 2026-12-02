using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace MDev
{
    internal static class StandaloneBootstrap
    {
        private const string RES_PREFIX = "MDev.Embedded.";
        private const string LOADER_RES_NAME = "MDev.Embedded.WebView2Loader.dll";
        private const string ASSETS_ZIP_RES_NAME = "MDev.Embedded.assets.zip";

        private static readonly object _sync = new object();
        private static readonly Dictionary<string, Assembly> _loadedAssemblies =
            new Dictionary<string, Assembly>(StringComparer.OrdinalIgnoreCase);

        private static Dictionary<string, byte[]> _embeddedAssets;
        private static string _nativeLoaderFolder;
        private static bool _initialized;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool SetDllDirectory(string lpPathName);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibrary(string lpFileName);

        public static string NativeLoaderFolder
        {
            get { return _nativeLoaderFolder; }
        }

        public static void Initialize()
        {
            lock (_sync)
            {
                if (_initialized)
                {
                    return;
                }

                AppDomain.CurrentDomain.AssemblyResolve += OnResolveAssembly;
                PrepareNativeWebView2Loader();
                LoadEmbeddedAssetsArchive();

                _initialized = true;
            }
        }

        private static Assembly OnResolveAssembly(object sender, ResolveEventArgs args)
        {
            AssemblyName requested = new AssemblyName(args.Name);
            string shortName = requested.Name;
            if (string.IsNullOrEmpty(shortName))
            {
                return null;
            }

            lock (_sync)
            {
                Assembly cached;
                if (_loadedAssemblies.TryGetValue(shortName, out cached))
                {
                    return cached;
                }

                string resourceName = RES_PREFIX + shortName + ".dll";
                byte[] raw = ReadEmbeddedResourceBytes(resourceName);
                if (raw == null)
                {
                    return null;
                }

                Assembly loaded = Assembly.Load(raw);
                _loadedAssemblies[shortName] = loaded;
                return loaded;
            }
        }

        private static void PrepareNativeWebView2Loader()
        {
            byte[] loaderBytes = ReadEmbeddedResourceBytes(LOADER_RES_NAME);
            if (loaderBytes == null || loaderBytes.Length == 0)
            {
                // Fallback if running unbundled with WebView2Loader.dll next to exe
                string localDll = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "WebView2Loader.dll");
                if (File.Exists(localDll))
                {
                    _nativeLoaderFolder = AppDomain.CurrentDomain.BaseDirectory;
                    LoadLibrary(localDll);
                }
                return;
            }

            string hashTag = ComputeShortSha256(loaderBytes);
            string[] baseCandidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MDev", "runtime", hashTag),
                Path.Combine(Path.GetTempPath(), "MDev_runtime", hashTag),
                Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".mdev_runtime")
            };

            for (int i = 0; i < baseCandidates.Length; i++)
            {
                try
                {
                    string dir = baseCandidates[i];
                    if (!Directory.Exists(dir))
                    {
                        Directory.CreateDirectory(dir);
                    }

                    string dllPath = Path.Combine(dir, "WebView2Loader.dll");
                    bool needWrite = true;
                    if (File.Exists(dllPath))
                    {
                        FileInfo fi = new FileInfo(dllPath);
                        if (fi.Length == loaderBytes.Length)
                        {
                            needWrite = false;
                        }
                    }

                    if (needWrite)
                    {
                        File.WriteAllBytes(dllPath, loaderBytes);
                    }

                    SetDllDirectory(dir);
                    IntPtr handle = LoadLibrary(dllPath);
                    if (handle != IntPtr.Zero)
                    {
                        _nativeLoaderFolder = dir;
                        return;
                    }
                }
                catch
                {
                    // Try next writable folder candidate
                }
            }
        }

        private static void LoadEmbeddedAssetsArchive()
        {
            _embeddedAssets = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);

            byte[] zipBytes = ReadEmbeddedResourceBytes(ASSETS_ZIP_RES_NAME);
            if (zipBytes == null || zipBytes.Length == 0)
            {
                return;
            }

            using (MemoryStream ms = new MemoryStream(zipBytes, false))
            using (ZipArchive archive = new ZipArchive(ms, ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    if (string.IsNullOrEmpty(entry.Name) && entry.FullName.EndsWith("/"))
                    {
                        continue;
                    }

                    string normalizedKey = NormalizeAssetPath(entry.FullName);
                    using (Stream entryStream = entry.Open())
                    using (MemoryStream outStream = new MemoryStream())
                    {
                        entryStream.CopyTo(outStream);
                        _embeddedAssets[normalizedKey] = outStream.ToArray();
                    }
                }
            }
        }

        public static bool HasEmbeddedAssets
        {
            get { return _embeddedAssets != null && _embeddedAssets.Count > 0; }
        }

        public static bool TryGetEmbeddedAsset(string relativePath, out byte[] data, out string contentType)
        {
            data = null;
            contentType = "application/octet-stream";

            string key = NormalizeAssetPath(relativePath);
            if (string.IsNullOrEmpty(key))
            {
                key = "index.html";
            }

            if (_embeddedAssets != null && _embeddedAssets.TryGetValue(key, out data))
            {
                contentType = GetMimeType(key);
                return true;
            }

            return false;
        }

        private static string NormalizeAssetPath(string path)
        {
            if (string.IsNullOrEmpty(path))
            {
                return string.Empty;
            }

            string clean = path.Replace('\\', '/').Trim();
            int qIdx = clean.IndexOf('?');
            if (qIdx >= 0)
            {
                clean = clean.Substring(0, qIdx);
            }
            int hIdx = clean.IndexOf('#');
            if (hIdx >= 0)
            {
                clean = clean.Substring(0, hIdx);
            }
            clean = clean.TrimStart('/');
            if (clean.StartsWith("assets/", StringComparison.OrdinalIgnoreCase))
            {
                clean = clean.Substring("assets/".Length);
            }
            return Uri.UnescapeDataString(clean);
        }

        public static string GetMimeType(string path)
        {
            string ext = Path.GetExtension(path ?? string.Empty).ToLowerInvariant();
            switch (ext)
            {
                case ".html":
                case ".htm":
                    return "text/html; charset=utf-8";
                case ".css":
                    return "text/css; charset=utf-8";
                case ".js":
                    return "application/javascript; charset=utf-8";
                case ".json":
                    return "application/json; charset=utf-8";
                case ".woff2":
                    return "font/woff2";
                case ".woff":
                    return "font/woff";
                case ".ttf":
                    return "font/ttf";
                case ".svg":
                    return "image/svg+xml";
                case ".png":
                    return "image/png";
                case ".jpg":
                case ".jpeg":
                    return "image/jpeg";
                case ".gif":
                    return "image/gif";
                case ".webp":
                    return "image/webp";
                case ".bmp":
                    return "image/bmp";
                case ".avif":
                    return "image/avif";
                case ".ico":
                    return "image/x-icon";
                default:
                    return "application/octet-stream";
            }
        }

        private static byte[] ReadEmbeddedResourceBytes(string resourceName)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream stream = asm.GetManifestResourceStream(resourceName))
            {
                if (stream == null)
                {
                    return null;
                }
                using (MemoryStream ms = new MemoryStream())
                {
                    stream.CopyTo(ms);
                    return ms.ToArray();
                }
            }
        }

        private static string ComputeShortSha256(byte[] data)
        {
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(data);
                char[] hex = new char[16];
                const string alphabet = "0123456789abcdef";
                for (int i = 0; i < 8; i++)
                {
                    hex[i * 2] = alphabet[hash[i] >> 4];
                    hex[i * 2 + 1] = alphabet[hash[i] & 0x0F];
                }
                return new string(hex);
            }
        }
    }
}
