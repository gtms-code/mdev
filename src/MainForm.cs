using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MDev
{
    internal sealed class TabRecord
    {
        public string Id { get; set; }
        public string FilePath { get; set; }
        public string FileName { get; set; }
        public string Content { get; set; }
        public string Encoding { get; set; }
        public string LineEnding { get; set; }
        public bool IsDirty { get; set; }
        public string DiskByteHash { get; set; }
    }

    public sealed class MainForm : Form
    {
        private const string APP_TITLE = "MDev Markdown Editor";
        private const string VIRTUAL_APP_HOST = "app.mdev.local";
        private const string VIRTUAL_DOC_HOST = "doc.mdev.local";

        private readonly WebView2 _webView;
        private readonly JavaScriptSerializer _json;
        private readonly string[] _initialFilePaths;
        private readonly string _verifyOutFile;

        private readonly Dictionary<string, TabRecord> _tabs;
        private readonly List<string> _tabOrder;
        private string _activeTabId;
        private int _nextTabSeq;
        private int _nextUntitledSeq;
        private bool _initialIndexNavigationAllowed;

        public int VerifyExitCode { get; private set; }

        internal WebView2 InternalWebView
        {
            get { return _webView; }
        }

        public MainForm(string[] initialFilePaths)
            : this(initialFilePaths, null)
        {
        }

        public MainForm(string[] initialFilePaths, string verifyOutFile)
        {
            _initialFilePaths = initialFilePaths ?? new string[0];
            _verifyOutFile = verifyOutFile;
            VerifyExitCode = string.IsNullOrEmpty(verifyOutFile) ? 0 : 1;

            _tabs = new Dictionary<string, TabRecord>(StringComparer.Ordinal);
            _tabOrder = new List<string>();
            _activeTabId = null;
            _nextTabSeq = 1;
            _nextUntitledSeq = 1;
            _initialIndexNavigationAllowed = false;

            _json = new JavaScriptSerializer();
            _json.MaxJsonLength = int.MaxValue;

            this.Text = APP_TITLE;
            this.Width = 1380;
            this.Height = 880;
            this.MinimumSize = new Size(840, 540);
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(24, 25, 29);

            if (!string.IsNullOrEmpty(_verifyOutFile))
            {
                this.ShowInTaskbar = false;
                this.WindowState = FormWindowState.Minimized;
            }

            try
            {
                Icon appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (appIcon != null)
                {
                    this.Icon = appIcon;
                }
            }
            catch
            {
                // Ignore icon extraction errors
            }

            _webView = new WebView2();
            _webView.Dock = DockStyle.Fill;
            _webView.DefaultBackgroundColor = Color.FromArgb(24, 25, 29);
            this.Controls.Add(_webView);

            this.Load += MainForm_Load;
            this.Activated += MainForm_Activated;
            this.FormClosing += MainForm_FormClosing;
        }

        private void MainForm_Activated(object sender, EventArgs e)
        {
            try
            {
                if (_webView != null && _webView.Visible && !_webView.Focused)
                {
                    _webView.Focus();
                }
            }
            catch
            {
                // Ignore focus errors during window activation
            }
        }

        private async void MainForm_Load(object sender, EventArgs e)
        {
            try
            {
                if (!string.IsNullOrEmpty(StandaloneBootstrap.NativeLoaderFolder))
                {
                    try
                    {
                        CoreWebView2Environment.SetLoaderDllFolderPath(StandaloneBootstrap.NativeLoaderFolder);
                    }
                    catch
                    {
                        // Loader path may already be initialized
                    }
                }

                string userDataDir = ResolveWritableUserDataFolder();
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userDataDir, null);
                await _webView.EnsureCoreWebView2Async(env);

                ConfigureWebView();
            }
            catch (Exception ex)
            {
                if (!string.IsNullOrEmpty(_verifyOutFile))
                {
                    try { File.WriteAllText(_verifyOutFile, "ERROR: " + ex); } catch { }
                    VerifyExitCode = 1;
                    this.Close();
                    return;
                }

                MessageBox.Show(
                    this,
                    "WebView2 ランタイムの初期化に失敗しました。\r\nMicrosoft Edge WebView2 Runtime がインストールされているか確認してください。\r\n\r\n詳細: " + ex.Message,
                    APP_TITLE,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private string ResolveWritableUserDataFolder()
        {
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MDev", "WebView2"),
                Path.Combine(Path.GetTempPath(), "MDev_WebView2"),
                Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".webview2_data")
            };

            for (int i = 0; i < candidates.Length; i++)
            {
                try
                {
                    string dir = candidates[i];
                    if (!Directory.Exists(dir))
                    {
                        Directory.CreateDirectory(dir);
                    }
                    string probe = Path.Combine(dir, ".write_test");
                    File.WriteAllText(probe, "ok");
                    File.Delete(probe);
                    return dir;
                }
                catch
                {
                    // Try next candidate
                }
            }

            return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".webview2_data");
        }

        private void ConfigureWebView()
        {
            CoreWebView2 core = _webView.CoreWebView2;

            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = true;
            core.Settings.IsZoomControlEnabled = true;
            try
            {
                // Prevents Ctrl+R, Ctrl+F5, F5, Alt+Left/Right from reloading/navigating WebView (#2)
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            }
            catch
            {
                // Ignore if unsupported on older runtime
            }

            core.AddWebResourceRequestedFilter(
                "https://" + VIRTUAL_APP_HOST + "/*",
                CoreWebView2WebResourceContext.All
            );
            core.AddWebResourceRequestedFilter(
                "https://" + VIRTUAL_DOC_HOST + "/*",
                CoreWebView2WebResourceContext.All
            );
            core.WebResourceRequested += Core_WebResourceRequested;

            core.WebMessageReceived += Core_WebMessageReceived;
            core.NewWindowRequested += Core_NewWindowRequested;
            core.NavigationStarting += Core_NavigationStarting;

            _initialIndexNavigationAllowed = true;
            core.Navigate("https://" + VIRTUAL_APP_HOST + "/index.html");
        }

        private string FindFallbackAssetsDirectory()
        {
            string cur = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
            for (int depth = 0; depth < 4 && !string.IsNullOrEmpty(cur); depth++)
            {
                string candidate = Path.Combine(cur, "assets");
                if (Directory.Exists(candidate))
                {
                    return candidate;
                }
                DirectoryInfo parent = Directory.GetParent(cur);
                cur = parent != null ? parent.FullName : null;
            }
            return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "assets");
        }

        private void Core_WebResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            try
            {
                Uri uri;
                if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out uri))
                {
                    return;
                }

                // 1. Serve application UI assets (index.html, CSS, JS, KaTeX fonts)
                if (string.Equals(uri.Host, VIRTUAL_APP_HOST, StringComparison.OrdinalIgnoreCase))
                {
                    byte[] assetBytes = null;
                    string contentType = null;

                    if (StandaloneBootstrap.HasEmbeddedAssets)
                    {
                        StandaloneBootstrap.TryGetEmbeddedAsset(uri.AbsolutePath, out assetBytes, out contentType);
                    }
                    else
                    {
                        string assetsDir = FindFallbackAssetsDirectory();
                        string rel = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/')).Replace('/', Path.DirectorySeparatorChar);
                        if (string.IsNullOrEmpty(rel)) rel = "index.html";
                        string diskAsset = Path.GetFullPath(Path.Combine(assetsDir, rel));
                        if (diskAsset.StartsWith(Path.GetFullPath(assetsDir), StringComparison.OrdinalIgnoreCase) && File.Exists(diskAsset))
                        {
                            assetBytes = File.ReadAllBytes(diskAsset);
                            contentType = StandaloneBootstrap.GetMimeType(diskAsset);
                        }
                    }

                    if (assetBytes != null)
                    {
                        MemoryStream stream = new MemoryStream(assetBytes, false);
                        string headers = "Content-Type: " + contentType + "\r\nAccess-Control-Allow-Origin: *";
                        e.Response = _webView.CoreWebView2.Environment.CreateWebResourceResponse(stream, 200, "OK", headers);
                    }
                    else
                    {
                        MemoryStream empty = new MemoryStream(new byte[0], false);
                        e.Response = _webView.CoreWebView2.Environment.CreateWebResourceResponse(empty, 404, "Not Found", "Content-Type: text/plain");
                    }
                    return;
                }

                // 2. Dynamically serve local images/assets per tab folder (#7 - query param avoids '../' collapsing!)
                // Primary URL shape: https://doc.mdev.local/__asset__?tab=<tabId>&path=<encodeURIComponent(rawSrc)>
                if (string.Equals(uri.Host, VIRTUAL_DOC_HOST, StringComparison.OrdinalIgnoreCase))
                {
                    string reqTabId = GetQueryParameter(uri.Query, "tab");
                    string rawAssetPath = GetQueryParameter(uri.Query, "path");

                    if (string.IsNullOrEmpty(rawAssetPath))
                    {
                        string trimmed = uri.AbsolutePath.TrimStart('/');
                        int slashIdx = trimmed.IndexOf('/');
                        if (slashIdx > 0)
                        {
                            reqTabId = Uri.UnescapeDataString(trimmed.Substring(0, slashIdx));
                            rawAssetPath = Uri.UnescapeDataString(trimmed.Substring(slashIdx + 1));
                        }
                    }

                    if (!string.IsNullOrEmpty(rawAssetPath))
                    {
                        string candidate = ResolveLocalImageCandidate(reqTabId, rawAssetPath);
                        if (!string.IsNullOrEmpty(candidate) && File.Exists(candidate))
                        {
                            byte[] imgBytes = File.ReadAllBytes(candidate);
                            string mime = StandaloneBootstrap.GetMimeType(candidate);
                            MemoryStream imgStream = new MemoryStream(imgBytes, false);
                            string imgHeaders = "Content-Type: " + mime + "\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *";
                            e.Response = _webView.CoreWebView2.Environment.CreateWebResourceResponse(imgStream, 200, "OK", imgHeaders);
                            return;
                        }
                    }

                    MemoryStream notFound = new MemoryStream(new byte[0], false);
                    e.Response = _webView.CoreWebView2.Environment.CreateWebResourceResponse(notFound, 404, "Not Found", "Content-Type: text/plain");
                }
            }
            catch
            {
                // Ignore resource serve failure
            }
        }

        private static string GetQueryParameter(string query, string key)
        {
            if (string.IsNullOrEmpty(query) || string.IsNullOrEmpty(key))
            {
                return null;
            }
            string q = query.TrimStart('?');
            string[] parts = q.Split('&');
            for (int i = 0; i < parts.Length; i++)
            {
                int eq = parts[i].IndexOf('=');
                if (eq > 0)
                {
                    string k = Uri.UnescapeDataString(parts[i].Substring(0, eq));
                    if (string.Equals(k, key, StringComparison.OrdinalIgnoreCase))
                    {
                        return Uri.UnescapeDataString(parts[i].Substring(eq + 1));
                    }
                }
            }
            return null;
        }

        // P2 & Q2 Security: Block UNC (\\server\share, //server/share, \/server/share, /\server\share),
        // file://server/share, and Win32/NT device (\\?\, \\.\, \??\) paths BEFORE touching Path.GetFullPath or File.Exists,
        // AND verify the post-GetFullPath result is a local drive path ([A-Za-z]:\) before File.Exists!
        private static bool IsUnsafeNetworkOrDevicePath(string rawPath)
        {
            if (string.IsNullOrWhiteSpace(rawPath))
            {
                return true;
            }
            string s = rawPath.Trim();
            string norm = s.Replace('/', '\\');
            if (norm.StartsWith("\\\\", StringComparison.Ordinal) ||
                norm.StartsWith("\\??\\", StringComparison.Ordinal))
            {
                return true;
            }
            if (s.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
            {
                string afterScheme = s.Substring(5).Replace('/', '\\');
                // Reject file:\\server\share, file:\/server/share, file:/\server/share, file://host/share
                if (afterScheme.StartsWith("\\\\", StringComparison.Ordinal) &&
                    !(afterScheme.StartsWith("\\\\\\", StringComparison.Ordinal) &&
                      afterScheme.Length >= 5 &&
                      char.IsLetter(afterScheme[3]) &&
                      afterScheme[4] == ':'))
                {
                    return true;
                }

                Uri u;
                if (!Uri.TryCreate(s, UriKind.Absolute, out u) || !u.IsFile || u.IsUnc || !string.IsNullOrEmpty(u.Host))
                {
                    return true;
                }
                string lp = u.LocalPath.Replace('/', '\\');
                if (lp.StartsWith("\\\\", StringComparison.Ordinal) || lp.StartsWith("\\??\\", StringComparison.Ordinal))
                {
                    return true;
                }
            }
            return false;
        }

        private static bool IsSafeResolvedLocalDrivePath(string fullPath)
        {
            if (string.IsNullOrEmpty(fullPath))
            {
                return false;
            }
            if (fullPath.StartsWith("\\\\", StringComparison.Ordinal) ||
                fullPath.StartsWith("//", StringComparison.Ordinal) ||
                fullPath.StartsWith("\\??\\", StringComparison.Ordinal))
            {
                return false;
            }
            return fullPath.Length >= 3 &&
                   ((fullPath[0] >= 'A' && fullPath[0] <= 'Z') || (fullPath[0] >= 'a' && fullPath[0] <= 'z')) &&
                   fullPath[1] == ':' &&
                   fullPath[2] == '\\';
        }

        internal static string TryGetUncShareRoot(string path)
        {
            if (string.IsNullOrWhiteSpace(path))
            {
                return null;
            }
            string norm = path.Trim().Replace('/', '\\');
            if (!norm.StartsWith("\\\\", StringComparison.Ordinal) ||
                norm.StartsWith("\\\\\\", StringComparison.Ordinal) ||
                norm.StartsWith("\\\\?\\", StringComparison.Ordinal) ||
                norm.StartsWith("\\\\.\\", StringComparison.Ordinal) ||
                norm.StartsWith("\\??\\", StringComparison.Ordinal))
            {
                return null;
            }

            int shareSep = norm.IndexOf('\\', 2);
            if (shareSep <= 2 || shareSep + 1 >= norm.Length || norm[shareSep + 1] == '\\')
            {
                return null;
            }

            string serverName = norm.Substring(2, shareSep - 2);
            if (serverName == "." || serverName == "..")
            {
                return null;
            }

            int afterShare = norm.IndexOf('\\', shareSep + 1);
            string shareName = afterShare >= 0
                ? norm.Substring(shareSep + 1, afterShare - shareSep - 1)
                : norm.Substring(shareSep + 1);
            if (string.IsNullOrEmpty(shareName) || shareName == "." || shareName == "..")
            {
                return null;
            }

            return afterShare >= 0 ? norm.Substring(0, afterShare) : norm;
        }

        // R2 + P2 + Q2 Security: Allow local drive paths ([A-Za-z]:\), AND when the open document itself lives on a UNC share
        // (\\server\share\...), allow resolved paths strictly inside that SAME \\server\share\ root (blocking all other servers/shares)!
        internal static bool IsAllowedResolvedPathForDocument(string resolvedFullPath, string documentFilePath)
        {
            if (string.IsNullOrEmpty(resolvedFullPath))
            {
                return false;
            }
            if (resolvedFullPath.StartsWith("\\\\?\\", StringComparison.Ordinal) ||
                resolvedFullPath.StartsWith("\\\\.\\", StringComparison.Ordinal) ||
                resolvedFullPath.StartsWith("\\??\\", StringComparison.Ordinal) ||
                resolvedFullPath.StartsWith("//", StringComparison.Ordinal))
            {
                return false;
            }

            if (IsSafeResolvedLocalDrivePath(resolvedFullPath))
            {
                return true;
            }

            if (!string.IsNullOrEmpty(documentFilePath))
            {
                string docShareRoot = TryGetUncShareRoot(documentFilePath);
                if (!string.IsNullOrEmpty(docShareRoot))
                {
                    string targetShareRoot = TryGetUncShareRoot(resolvedFullPath);
                    if (!string.IsNullOrEmpty(targetShareRoot) &&
                        string.Equals(docShareRoot, targetShareRoot, StringComparison.OrdinalIgnoreCase) &&
                        resolvedFullPath.StartsWith(docShareRoot + "\\", StringComparison.OrdinalIgnoreCase))
                    {
                        return true;
                    }
                }
            }
            return false;
        }

        internal static string ResolveDocumentRelativeTarget(string documentFilePath, string candidateRaw, out bool blockedByUncPolicy)
        {
            blockedByUncPolicy = false;
            if (IsUnsafeNetworkOrDevicePath(candidateRaw))
            {
                blockedByUncPolicy = true;
                return null;
            }

            string cleaned = candidateRaw.Trim();
            if (cleaned.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
            {
                Uri fileUri;
                if (Uri.TryCreate(cleaned, UriKind.Absolute, out fileUri) && fileUri.IsFile && !fileUri.IsUnc && string.IsNullOrEmpty(fileUri.Host))
                {
                    string local = Path.GetFullPath(fileUri.LocalPath);
                    if (IsAllowedResolvedPathForDocument(local, documentFilePath))
                    {
                        return local;
                    }
                }
                blockedByUncPolicy = true;
                return null;
            }

            string winPath = cleaned.Replace('/', Path.DirectorySeparatorChar);
            if (IsUnsafeNetworkOrDevicePath(winPath))
            {
                blockedByUncPolicy = true;
                return null;
            }

            string docShareRoot = TryGetUncShareRoot(documentFilePath);

            // Single leading '\' or '/' (root-relative path like '/img/pic.png')
            if (winPath.StartsWith("\\", StringComparison.Ordinal))
            {
                if (!string.IsNullOrEmpty(docShareRoot))
                {
                    string shareRooted = Path.GetFullPath(Path.Combine(docShareRoot, winPath.TrimStart('\\')));
                    if (IsAllowedResolvedPathForDocument(shareRooted, documentFilePath))
                    {
                        return shareRooted;
                    }
                    blockedByUncPolicy = true;
                    return null;
                }
                string driveRooted = Path.GetFullPath(winPath);
                if (IsAllowedResolvedPathForDocument(driveRooted, documentFilePath))
                {
                    return driveRooted;
                }
                blockedByUncPolicy = true;
                return null;
            }

            if (Path.IsPathRooted(winPath))
            {
                string rootedFull = Path.GetFullPath(winPath);
                if (IsAllowedResolvedPathForDocument(rootedFull, documentFilePath))
                {
                    return rootedFull;
                }
                blockedByUncPolicy = true;
                return null;
            }

            if (!string.IsNullOrEmpty(documentFilePath))
            {
                string baseFolder = Path.GetDirectoryName(documentFilePath);
                if (!string.IsNullOrEmpty(baseFolder))
                {
                    string combinedFull = Path.GetFullPath(Path.Combine(baseFolder, winPath));
                    if (IsAllowedResolvedPathForDocument(combinedFull, documentFilePath))
                    {
                        return combinedFull;
                    }
                    blockedByUncPolicy = true;
                }
            }
            return null;
        }

        private string ResolveSingleLocalImagePath(string reqTabId, string candidateRaw)
        {
            TabRecord tabRec = GetTabOrActive(reqTabId);
            string docPath = tabRec != null ? tabRec.FilePath : null;
            bool blocked;
            return ResolveDocumentRelativeTarget(docPath, candidateRaw, out blocked);
        }

        private string ResolveLocalImageCandidate(string reqTabId, string rawAssetPath)
        {
            try
            {
                if (IsUnsafeNetworkOrDevicePath(rawAssetPath))
                {
                    return null;
                }

                string cleaned = rawAssetPath.Trim();
                // Strip '?query' suffix (e.g. 'pic.png?x=1') — '?' is never valid in a Windows filename
                int qIdx = cleaned.IndexOf('?');
                if (qIdx >= 0)
                {
                    cleaned = cleaned.Substring(0, qIdx);
                }

                string primary = ResolveSingleLocalImagePath(reqTabId, cleaned);
                if (!string.IsNullOrEmpty(primary) && File.Exists(primary))
                {
                    return primary;
                }

                // Fallback: if path had a URL '#fragment' (e.g. 'pic.png#dark') rather than '#' in filename, try without '#'
                int hashIdx = cleaned.IndexOf('#');
                if (hashIdx > 0)
                {
                    string withoutHash = cleaned.Substring(0, hashIdx);
                    string fallback = ResolveSingleLocalImagePath(reqTabId, withoutHash);
                    if (!string.IsNullOrEmpty(fallback) && File.Exists(fallback))
                    {
                        return fallback;
                    }
                }
                return primary;
            }
            catch
            {
                // Invalid path characters
            }
            return null;
        }

        private void Core_NewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            OpenExternalUrlSafely(e.Uri);
        }

        private void Core_NavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (string.IsNullOrEmpty(e.Uri))
            {
                return;
            }

            // Allow ONLY the single initial load of https://app.mdev.local/index.html (#1, #2)
            if (_initialIndexNavigationAllowed &&
                string.Equals(e.Uri, "https://" + VIRTUAL_APP_HOST + "/index.html", StringComparison.OrdinalIgnoreCase))
            {
                _initialIndexNavigationAllowed = false;
                return;
            }

            // Block ALL other navigations (prevents 404 pages, Alt+Left, Ctrl+R reloads, etc.)
            e.Cancel = true;

            Uri uri;
            if (Uri.TryCreate(e.Uri, UriKind.Absolute, out uri))
            {
                if (uri.IsFile && !uri.IsUnc && string.IsNullOrEmpty(uri.Host) && !IsUnsafeNetworkOrDevicePath(e.Uri))
                {
                    try
                    {
                        string navLocal = Path.GetFullPath(uri.LocalPath);
                        if (!IsUnsafeNetworkOrDevicePath(navLocal) && IsSafeResolvedLocalDrivePath(navLocal) && File.Exists(navLocal))
                        {
                            OpenFilePathsIntoTabs(new string[] { navLocal }, true, false);
                        }
                    }
                    catch
                    {
                        // Ignore invalid file URI
                    }
                }
                else if (string.Equals(uri.Host, VIRTUAL_APP_HOST, StringComparison.OrdinalIgnoreCase))
                {
                    string rel = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'));
                    if (!string.IsNullOrEmpty(rel) && !string.Equals(rel, "index.html", StringComparison.OrdinalIgnoreCase))
                    {
                        HandleOpenRelativeLink(_activeTabId, rel + uri.Fragment);
                    }
                }
                else if (uri.Scheme == "http" || uri.Scheme == "https" || uri.Scheme == "mailto")
                {
                    OpenExternalUrlSafely(e.Uri);
                }
            }
        }

        private void OpenExternalUrlSafely(string url)
        {
            try
            {
                if (!string.IsNullOrEmpty(url) &&
                    (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                     url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                     url.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase)))
                {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                }
            }
            catch
            {
                // Ignore external launch errors
            }
        }

        private string AllocateTabId()
        {
            string id = "tab-" + _nextTabSeq;
            _nextTabSeq++;
            return id;
        }

        private string AllocateUntitledName()
        {
            string name = _nextUntitledSeq == 1 ? "無題.md" : ("無題-" + _nextUntitledSeq + ".md");
            _nextUntitledSeq++;
            return name;
        }

        private TabRecord GetTabOrActive(string tabId)
        {
            if (!string.IsNullOrEmpty(tabId) && _tabs.ContainsKey(tabId))
            {
                return _tabs[tabId];
            }
            if (!string.IsNullOrEmpty(_activeTabId) && _tabs.ContainsKey(_activeTabId))
            {
                return _tabs[_activeTabId];
            }
            return null;
        }

        private TabRecord FindOpenTabByFilePath(string filePath)
        {
            if (string.IsNullOrEmpty(filePath))
            {
                return null;
            }
            string full;
            try
            {
                full = Path.GetFullPath(filePath);
            }
            catch
            {
                full = filePath;
            }

            for (int i = 0; i < _tabOrder.Count; i++)
            {
                string id = _tabOrder[i];
                TabRecord rec;
                if (_tabs.TryGetValue(id, out rec) && !string.IsNullOrEmpty(rec.FilePath))
                {
                    if (string.Equals(rec.FilePath, full, StringComparison.OrdinalIgnoreCase))
                    {
                        return rec;
                    }
                }
            }
            return null;
        }

        private void Core_WebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                Dictionary<string, object> msg = _json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
                if (msg == null || !msg.ContainsKey("type"))
                {
                    return;
                }

                string type = Convert.ToString(msg["type"]);
                UpdateTabSnapshotFromMessage(msg);

                switch (type)
                {
                    case "ready":
                        HandleReady();
                        break;

                    case "syncTab":
                        UpdateWindowTitle();
                        break;

                    case "activateTab":
                        HandleActivateTab(GetStringProp(msg, "tabId", null));
                        break;

                    case "newFile":
                    case "newTab":
                        HandleNewTab(false);
                        break;

                    case "openFile":
                        HandleOpenFileDialog();
                        break;

                    case "saveFile":
                        HandleSaveTab(GetStringProp(msg, "tabId", _activeTabId), false);
                        break;

                    case "saveFileAs":
                        HandleSaveTab(GetStringProp(msg, "tabId", _activeTabId), true);
                        break;

                    case "reloadFromDisk":
                        HandleReloadFromDisk(GetStringProp(msg, "tabId", _activeTabId));
                        break;

                    case "reopenWithEncoding":
                        HandleReopenWithEncoding(
                            GetStringProp(msg, "tabId", _activeTabId),
                            GetStringProp(msg, "targetEncoding", EncodingHelper.ENC_UTF8)
                        );
                        break;

                    case "requestCloseTabs":
                        HandleRequestCloseTabs(msg);
                        break;

                    case "openDroppedFile":
                        HandleDroppedFiles(e, msg);
                        break;

                    case "openRelativeLink":
                        HandleOpenRelativeLink(
                            GetStringProp(msg, "tabId", _activeTabId),
                            GetStringProp(msg, "href", string.Empty)
                        );
                        break;

                    case "copyFilePath":
                        HandleCopyFilePath(GetStringProp(msg, "tabId", _activeTabId));
                        break;

                    case "setClipboard":
                        HandleSetClipboard(GetStringProp(msg, "text", string.Empty));
                        break;

                    case "requestPaste":
                        HandleRequestPaste(GetStringProp(msg, "tabId", _activeTabId));
                        break;

                    case "exitApp":
                        this.Close();
                        break;

                    case "openExternal":
                        OpenExternalUrlSafely(GetStringProp(msg, "url", string.Empty));
                        break;

                    case "print":
                        try
                        {
                            _webView.CoreWebView2.ShowPrintUI(CoreWebView2PrintDialogKind.Browser);
                        }
                        catch
                        {
                            SendToWebView(new Dictionary<string, object> { { "type", "fallbackPrint" } });
                        }
                        break;
                }
            }
            catch (Exception ex)
            {
                SendToast("エラーが発生しました: " + ex.Message, "error");
            }
        }

        private void UpdateTabSnapshotFromMessage(Dictionary<string, object> msg)
        {
            string tabId = GetStringProp(msg, "tabId", null);
            if (string.IsNullOrEmpty(tabId) || !_tabs.ContainsKey(tabId))
            {
                return;
            }

            TabRecord rec = _tabs[tabId];
            if (msg.ContainsKey("content") && msg["content"] != null)
            {
                rec.Content = Convert.ToString(msg["content"]);
            }
            if (msg.ContainsKey("encoding") && msg["encoding"] != null)
            {
                rec.Encoding = EncodingHelper.NormalizeEncodingName(Convert.ToString(msg["encoding"]));
            }
            if (msg.ContainsKey("lineEnding") && msg["lineEnding"] != null)
            {
                rec.LineEnding = EncodingHelper.NormalizeLineEndingName(Convert.ToString(msg["lineEnding"]));
            }
            if (msg.ContainsKey("isDirty") && msg["isDirty"] != null)
            {
                rec.IsDirty = Convert.ToBoolean(msg["isDirty"]);
            }
        }

        private string GetStringProp(Dictionary<string, object> msg, string key, string fallback)
        {
            if (msg != null && msg.ContainsKey(key) && msg[key] != null)
            {
                return Convert.ToString(msg[key]);
            }
            return fallback;
        }

        private void HandleReady()
        {
            // If tabs already exist in C# memory (e.g. if WebView ever re-initialized), restore them safely (#2)
            if (_tabOrder.Count > 0)
            {
                for (int i = 0; i < _tabOrder.Count; i++)
                {
                    TabRecord existing = _tabs[_tabOrder[i]];
                    SendTabPayload("openTab", existing, existing.Id == _activeTabId);
                }
                if (!string.IsNullOrEmpty(_activeTabId))
                {
                    SendFocusTab(_activeTabId);
                }
                return;
            }

            bool hadStartupArgs = _initialFilePaths != null && _initialFilePaths.Length > 0;
            if (hadStartupArgs)
            {
                OpenFilePathsIntoTabs(_initialFilePaths, true, true);
            }

            if (_tabOrder.Count == 0)
            {
                // If startup file arg was missing/failed (#17), open a blank untitled tab instead of Welcome doc
                string initialText = hadStartupArgs ? string.Empty : GetDefaultSampleMarkdown();
                CreateAndSendTab(
                    initialText,
                    null,
                    AllocateUntitledName(),
                    EncodingHelper.ENC_UTF8,
                    EncodingHelper.EOL_CRLF,
                    false,
                    null,
                    true
                );
            }

            if (!string.IsNullOrEmpty(_verifyOutFile))
            {
                RunStandaloneSelfCheckAsync();
            }
        }

        private async void RunStandaloneSelfCheckAsync()
        {
            try
            {
                await System.Threading.Tasks.Task.Delay(400);
                string resultJson = await _webView.CoreWebView2.ExecuteScriptAsync(@"
                  JSON.stringify({
                    hasMenubar: !!document.getElementById('menubar'),
                    hasTab: document.querySelectorAll('#tab-list .tab-item').length >= 1,
                    hasH1: !!document.querySelector('#preview-content h1'),
                    katexCount: document.querySelectorAll('#preview-content .katex').length,
                    hasTable: !!document.querySelector('#preview-content table th'),
                    hasHljs: !!document.querySelector('#preview-content code.hljs .hljs-keyword')
                  })
                ");
                string inner = _json.Deserialize<string>(resultJson);
                File.WriteAllText(_verifyOutFile, "OK:" + inner);
                VerifyExitCode = 0;
            }
            catch (Exception ex)
            {
                try { File.WriteAllText(_verifyOutFile, "ERROR:" + ex); } catch { }
                VerifyExitCode = 1;
            }
            finally
            {
                this.Close();
            }
        }

        private void HandleActivateTab(string tabId)
        {
            if (string.IsNullOrEmpty(tabId) || !_tabs.ContainsKey(tabId))
            {
                return;
            }
            _activeTabId = tabId;
            UpdateWindowTitle();
        }

        private void HandleNewTab(bool silentToast)
        {
            CreateAndSendTab(
                string.Empty,
                null,
                AllocateUntitledName(),
                EncodingHelper.ENC_UTF8,
                EncodingHelper.EOL_CRLF,
                false,
                null,
                true
            );
            if (!silentToast)
            {
                SendToast("新しいタブを作成しました", "info");
            }
        }

        private TabRecord CreateAndSendTab(
            string content,
            string filePath,
            string fileName,
            string encoding,
            string lineEnding,
            bool isDirty,
            string diskByteHash,
            bool activate)
        {
            TabRecord rec = new TabRecord();
            rec.Id = AllocateTabId();
            rec.FilePath = filePath;
            rec.FileName = !string.IsNullOrEmpty(filePath) ? Path.GetFileName(filePath) : fileName;
            rec.Content = content ?? string.Empty;
            rec.Encoding = EncodingHelper.NormalizeEncodingName(encoding);
            rec.LineEnding = EncodingHelper.NormalizeLineEndingName(lineEnding);
            rec.IsDirty = isDirty;
            rec.DiskByteHash = diskByteHash;

            _tabs[rec.Id] = rec;
            _tabOrder.Add(rec.Id);

            if (activate || string.IsNullOrEmpty(_activeTabId))
            {
                _activeTabId = rec.Id;
            }

            UpdateWindowTitle();
            SendTabPayload("openTab", rec, activate);
            return rec;
        }

        private void ReplaceExistingTabWithDocument(TabRecord rec, TextDocumentData doc)
        {
            rec.FilePath = doc.FilePath;
            rec.FileName = Path.GetFileName(doc.FilePath);
            rec.Content = doc.Content ?? string.Empty;
            rec.Encoding = doc.EncodingName;
            rec.LineEnding = doc.LineEnding;
            rec.IsDirty = false;
            rec.DiskByteHash = doc.DiskByteHash;

            _activeTabId = rec.Id;
            UpdateWindowTitle();
            SendTabPayload("replaceTabDocument", rec, true);
        }

        private void SendTabPayload(string messageType, TabRecord rec, bool activate)
        {
            bool hasDiskFile = !string.IsNullOrEmpty(rec.FilePath) && File.Exists(rec.FilePath);
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = messageType;
            payload["tabId"] = rec.Id;
            payload["content"] = rec.Content ?? string.Empty;
            payload["filePath"] = hasDiskFile ? rec.FilePath : null;
            payload["fileName"] = rec.FileName ?? "無題.md";
            payload["encoding"] = rec.Encoding;
            payload["lineEnding"] = rec.LineEnding;
            payload["isDirty"] = rec.IsDirty;
            payload["hasDiskFile"] = hasDiskFile;
            payload["activate"] = activate;
            SendToWebView(payload);
        }

        private void HandleOpenFileDialog()
        {
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "Markdown ファイルを開く（複数選択可）";
                dlg.Filter = "Markdown ファイル (*.md;*.markdown;*.mdown;*.txt)|*.md;*.markdown;*.mdown;*.txt|すべてのファイル (*.*)|*.*";
                dlg.Multiselect = true;

                TabRecord active = GetTabOrActive(_activeTabId);
                if (active != null && !string.IsNullOrEmpty(active.FilePath))
                {
                    string dir = Path.GetDirectoryName(active.FilePath);
                    if (Directory.Exists(dir))
                    {
                        dlg.InitialDirectory = dir;
                    }
                }

                if (dlg.ShowDialog(this) == DialogResult.OK && dlg.FileNames != null && dlg.FileNames.Length > 0)
                {
                    OpenFilePathsIntoTabs(dlg.FileNames, true, false);
                }
            }
        }

        private void OpenFilePathsIntoTabs(string[] filePaths, bool showNotification, bool isStartupArgs)
        {
            if (filePaths == null || filePaths.Length == 0)
            {
                return;
            }

            int openedCount = 0;
            TabRecord lastTarget = null;
            bool switchedExisting = false;
            bool hadMixedEol = false;
            List<string> missingPaths = new List<string>();

            for (int i = 0; i < filePaths.Length; i++)
            {
                string path = filePaths[i];
                if (string.IsNullOrEmpty(path))
                {
                    continue;
                }

                string fullPath;
                try
                {
                    fullPath = Path.GetFullPath(path);
                }
                catch
                {
                    missingPaths.Add(path);
                    continue;
                }

                if (!File.Exists(fullPath))
                {
                    missingPaths.Add(fullPath);
                    continue;
                }

                TabRecord existing = FindOpenTabByFilePath(fullPath);
                if (existing != null)
                {
                    lastTarget = existing;
                    switchedExisting = true;
                    continue;
                }

                try
                {
                    TextDocumentData doc = EncodingHelper.ReadFile(fullPath, null);
                    if (doc.HasMixedLineEndings)
                    {
                        hadMixedEol = true;
                    }

                    TabRecord active = GetTabOrActive(_activeTabId);
                    if (openedCount == 0 &&
                        active != null &&
                        string.IsNullOrEmpty(active.FilePath) &&
                        !active.IsDirty &&
                        string.IsNullOrEmpty(active.Content))
                    {
                        ReplaceExistingTabWithDocument(active, doc);
                        lastTarget = active;
                    }
                    else
                    {
                        lastTarget = CreateAndSendTab(
                            doc.Content,
                            doc.FilePath,
                            Path.GetFileName(doc.FilePath),
                            doc.EncodingName,
                            doc.LineEnding,
                            false,
                            doc.DiskByteHash,
                            true
                        );
                    }
                    openedCount++;
                }
                catch (Exception ex)
                {
                    if (isStartupArgs)
                    {
                        SendToast("読み込みエラー (" + Path.GetFileName(fullPath) + "): " + ex.Message, "error");
                    }
                    else
                    {
                        MessageBox.Show(
                            this,
                            "ファイルの読み込みに失敗しました:\r\n" + fullPath + "\r\n\r\n" + ex.Message,
                            APP_TITLE,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                    }
                }
            }

            if (lastTarget != null && _activeTabId != lastTarget.Id)
            {
                _activeTabId = lastTarget.Id;
                UpdateWindowTitle();
                SendFocusTab(lastTarget.Id);
            }
            else if (lastTarget != null && switchedExisting && openedCount == 0)
            {
                SendFocusTab(lastTarget.Id);
            }

            if (missingPaths.Count > 0)
            {
                string missingLabel = missingPaths.Count == 1
                    ? missingPaths[0]
                    : (missingPaths[0] + " 他 " + (missingPaths.Count - 1) + " 件");
                SendToast("エラー: 指定されたファイルが見つかりません — " + missingLabel, "error");
                return;
            }

            if (showNotification && lastTarget != null)
            {
                string mixedNote = hadMixedEol ? " ※混在改行を統一しました" : string.Empty;
                if (openedCount > 1)
                {
                    SendToast(openedCount + " 件のファイルをタブで開きました" + mixedNote, "success");
                }
                else if (openedCount == 1)
                {
                    SendToast(
                        lastTarget.FileName + " を開きました（" + lastTarget.Encoding + " / " + lastTarget.LineEnding + "）" + mixedNote,
                        "success"
                    );
                }
                else if (switchedExisting)
                {
                    SendToast("既に開いているタブ「" + lastTarget.FileName + "」に切り替えました", "info");
                }
            }
        }

        private void HandleOpenRelativeLink(string tabId, string rawHref)
        {
            if (string.IsNullOrEmpty(rawHref))
            {
                return;
            }

            string pathPart = rawHref;
            string anchorPart = string.Empty;
            int hashIdx = rawHref.IndexOf('#');
            if (hashIdx >= 0)
            {
                pathPart = rawHref.Substring(0, hashIdx);
                anchorPart = rawHref.Substring(hashIdx + 1);
            }

            int qIdx = pathPart.IndexOf('?');
            if (qIdx >= 0)
            {
                pathPart = pathPart.Substring(0, qIdx);
            }

            try
            {
                pathPart = Uri.UnescapeDataString(pathPart);
            }
            catch
            {
                // Keep raw pathPart
            }

            if (IsUnsafeNetworkOrDevicePath(pathPart))
            {
                SendToast("セキュリティ保護のためネットワーク共有パス（UNC）へのアクセスをブロックしました", "error");
                return;
            }

            TabRecord rec = GetTabOrActive(tabId);
            if (rec == null || string.IsNullOrEmpty(rec.FilePath))
            {
                SendToast("未保存のドキュメントからは相対リンク「" + pathPart + "」を開けません", "error");
                return;
            }

            string resolved;
            bool blockedByUnc;
            try
            {
                resolved = ResolveDocumentRelativeTarget(rec.FilePath, pathPart, out blockedByUnc);
            }
            catch
            {
                SendToast("無効なリンクパスです: " + pathPart, "error");
                return;
            }

            if (blockedByUnc || string.IsNullOrEmpty(resolved))
            {
                SendToast("セキュリティ保護のためネットワーク共有パス（UNC）へのアクセスをブロックしました", "error");
                return;
            }

            if (!File.Exists(resolved))
            {
                SendToast("リンク先のファイルが見つかりません: " + resolved, "error");
                return;
            }

            OpenFilePathsIntoTabs(new string[] { resolved }, true, false);

            if (!string.IsNullOrEmpty(anchorPart))
            {
                Dictionary<string, object> scrollMsg = new Dictionary<string, object>();
                scrollMsg["type"] = "scrollToAnchor";
                scrollMsg["anchor"] = anchorPart;
                SendToWebView(scrollMsg);
            }
        }

        private void SendFocusTab(string tabId)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "focusTab";
            payload["tabId"] = tabId;
            SendToWebView(payload);
        }

        private void HandleDroppedFiles(CoreWebView2WebMessageReceivedEventArgs e, Dictionary<string, object> msg)
        {
            List<string> droppedPaths = new List<string>();
            if (e.AdditionalObjects != null)
            {
                foreach (object obj in e.AdditionalObjects)
                {
                    CoreWebView2File wvFile = obj as CoreWebView2File;
                    if (wvFile != null && !string.IsNullOrEmpty(wvFile.Path) && File.Exists(wvFile.Path))
                    {
                        droppedPaths.Add(wvFile.Path);
                    }
                }
            }

            if (droppedPaths.Count > 0)
            {
                OpenFilePathsIntoTabs(droppedPaths.ToArray(), true, false);
                return;
            }

            string base64 = GetStringProp(msg, "base64", null);
            string fileName = GetStringProp(msg, "fileName", AllocateUntitledName());
            if (!string.IsNullOrEmpty(base64))
            {
                try
                {
                    byte[] bytes = Convert.FromBase64String(base64);
                    string enc = EncodingHelper.DetectEncoding(bytes);
                    System.Text.Encoding encodingObj = EncodingHelper.GetEncodingByName(enc);
                    string decoded;
                    if ((enc == EncodingHelper.ENC_UTF8 || enc == EncodingHelper.ENC_UTF8_BOM) &&
                        bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
                    {
                        decoded = encodingObj.GetString(bytes, 3, bytes.Length - 3);
                    }
                    else if (enc == EncodingHelper.ENC_UTF16_LE && bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
                    {
                        decoded = encodingObj.GetString(bytes, 2, bytes.Length - 2);
                    }
                    else if (enc == EncodingHelper.ENC_UTF16_BE && bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF)
                    {
                        decoded = encodingObj.GetString(bytes, 2, bytes.Length - 2);
                    }
                    else
                    {
                        decoded = encodingObj.GetString(bytes);
                    }

                    string eol = EncodingHelper.DetectLineEnding(decoded);
                    string content = EncodingHelper.NormalizeToLf(decoded);

                    CreateAndSendTab(content, null, fileName, enc, eol, true, null, true);
                    SendToast(fileName + " を新しいタブに読み込みました（" + enc + " / " + eol + "）", "success");
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        this,
                        "ドロップされたファイルの読み込みに失敗しました:\r\n" + ex.Message,
                        APP_TITLE,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
            }
        }

        private void HandleReloadFromDisk(string tabId)
        {
            TabRecord rec = GetTabOrActive(tabId);
            if (rec == null || string.IsNullOrEmpty(rec.FilePath) || !File.Exists(rec.FilePath))
            {
                SendToast("ディスク上に保存済みのファイルがあるタブでのみ再読み込みできます", "info");
                return;
            }

            if (rec.IsDirty)
            {
                DialogResult res = MessageBox.Show(
                    this,
                    "タブ「" + rec.FileName + "」の未保存の編集内容は破棄され、ディスク上の最新の内容で読み込み直します。\r\nよろしいですか？",
                    APP_TITLE,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2
                );
                if (res != DialogResult.Yes)
                {
                    return;
                }
            }

            try
            {
                TextDocumentData doc = EncodingHelper.ReadFile(rec.FilePath, null);
                ReplaceExistingTabWithDocument(rec, doc);
                SendToast(rec.FileName + " をディスクから再読み込みしました", "success");
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    this,
                    "再読み込みに失敗しました。\r\n" + ex.Message,
                    APP_TITLE,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private void HandleReopenWithEncoding(string tabId, string targetEncoding)
        {
            TabRecord rec = GetTabOrActive(tabId);
            if (rec == null || string.IsNullOrEmpty(rec.FilePath) || !File.Exists(rec.FilePath))
            {
                SendToast("保存済みのファイルを開いているタブでのみ再読み込みできます", "info");
                return;
            }

            if (rec.IsDirty)
            {
                DialogResult res = MessageBox.Show(
                    this,
                    "タブ「" + rec.FileName + "」の未保存の編集内容は破棄され、「" + targetEncoding + "」で読み込み直します。\r\nよろしいですか？",
                    APP_TITLE,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2
                );
                if (res != DialogResult.Yes)
                {
                    return;
                }
            }

            try
            {
                TextDocumentData doc = EncodingHelper.ReadFile(rec.FilePath, targetEncoding);
                ReplaceExistingTabWithDocument(rec, doc);
                SendToast(rec.FileName + " を " + doc.EncodingName + " で開き直しました", "success");
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    this,
                    "ファイルの再読み込みに失敗しました。\r\n" + ex.Message,
                    APP_TITLE,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private bool HandleSaveTab(string tabId, bool saveAs)
        {
            TabRecord rec = GetTabOrActive(tabId);
            if (rec == null)
            {
                return false;
            }

            string targetPath = rec.FilePath;

            if (saveAs || string.IsNullOrEmpty(targetPath))
            {
                using (SaveFileDialog dlg = new SaveFileDialog())
                {
                    dlg.Title = (saveAs ? "名前を付けて保存 - " : "ファイルを保存 - ") + rec.FileName;
                    dlg.Filter = "Markdown ファイル (*.md)|*.md|テキストファイル (*.txt)|*.txt|すべてのファイル (*.*)|*.*";
                    dlg.DefaultExt = "md";
                    dlg.FileName = string.IsNullOrEmpty(rec.FilePath)
                        ? rec.FileName
                        : Path.GetFileName(rec.FilePath);

                    if (!string.IsNullOrEmpty(rec.FilePath))
                    {
                        string dir = Path.GetDirectoryName(rec.FilePath);
                        if (Directory.Exists(dir))
                        {
                            dlg.InitialDirectory = dir;
                        }
                    }

                    if (dlg.ShowDialog(this) != DialogResult.OK)
                    {
                        return false;
                    }
                    targetPath = Path.GetFullPath(dlg.FileName);

                    TabRecord conflict = FindOpenTabByFilePath(targetPath);
                    if (conflict != null && conflict.Id != rec.Id)
                    {
                        MessageBox.Show(
                            this,
                            "指定されたファイルは既に別のタブで開かれています。\r\n別のファイル名を指定するか、該当タブを閉じてから保存してください。",
                            APP_TITLE,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Warning
                        );
                        return false;
                    }
                }
            }
            else if (File.Exists(targetPath) && !string.IsNullOrEmpty(rec.DiskByteHash))
            {
                // #4: Detect external modifications before silently overwriting
                try
                {
                    string currentDiskHash = EncodingHelper.ComputeFileHashSafe(targetPath);
                    if (!string.IsNullOrEmpty(currentDiskHash) &&
                        !string.Equals(currentDiskHash, rec.DiskByteHash, StringComparison.OrdinalIgnoreCase))
                    {
                        SendFocusTab(rec.Id);
                        DialogResult extRes = MessageBox.Show(
                            this,
                            "ファイル「" + rec.FileName + "」は開いた後に他のプログラムによって変更されています。\r\n外部での変更内容を上書きして保存しますか？\r\n（「いいえ」を選ぶと保存を中止します。「ファイル → ディスクから再読み込み」で最新内容を確認できます）",
                            APP_TITLE,
                            MessageBoxButtons.YesNo,
                            MessageBoxIcon.Warning,
                            MessageBoxDefaultButton.Button2
                        );
                        if (extRes != DialogResult.Yes)
                        {
                            return false;
                        }
                    }
                }
                catch
                {
                    // Proceed to write attempt if hash check failed
                }
            }

            // #5: Check for characters unrepresentable in target encoding (e.g. emoji or accented Latin in Shift-JIS / EUC-JP)
            int lostCount;
            string samplePreview;
            bool forcedLossySave = false;
            if (EncodingHelper.HasUnrepresentableCharacters(rec.Content, rec.Encoding, out lostCount, out samplePreview))
            {
                SendFocusTab(rec.Id);
                DialogResult encRes = MessageBox.Show(
                    this,
                    "現在の文字コード「" + rec.Encoding + "」では表現できない文字が " + lostCount + " 文字含まれています（例: " + samplePreview + "）。\r\nこのまま保存すると「?」等に置き換わり文字が失われます。\r\n\r\n・「はい」: UTF-8 に切り替えてすべての文字を保持して保存（推奨）\r\n・「いいえ」: 文字が失われることを承知で " + rec.Encoding + " のまま保存\r\n・「キャンセル」: 保存を中止",
                    APP_TITLE,
                    MessageBoxButtons.YesNoCancel,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button1
                );

                if (encRes == DialogResult.Cancel)
                {
                    return false;
                }
                if (encRes == DialogResult.Yes)
                {
                    rec.Encoding = EncodingHelper.ENC_UTF8;
                }
                else
                {
                    forcedLossySave = true;
                }
            }

            try
            {
                string newHash = EncodingHelper.WriteFile(targetPath, rec.Content, rec.Encoding, rec.LineEnding);
                rec.FilePath = targetPath;
                rec.FileName = Path.GetFileName(targetPath);
                rec.IsDirty = false;
                rec.DiskByteHash = newHash;

                if (forcedLossySave)
                {
                    // Keep editor display truthful to what was actually written on disk (#5)
                    TextDocumentData reloaded = EncodingHelper.ReadFile(targetPath, rec.Encoding);
                    ReplaceExistingTabWithDocument(rec, reloaded);
                }
                else
                {
                    UpdateWindowTitle();
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["type"] = "tabSaved";
                    payload["tabId"] = rec.Id;
                    payload["filePath"] = rec.FilePath;
                    payload["fileName"] = rec.FileName;
                    payload["encoding"] = rec.Encoding;
                    payload["lineEnding"] = rec.LineEnding;
                    SendToWebView(payload);
                }

                SendToast(
                    rec.FileName + " を保存しました（" + rec.Encoding + " / " + rec.LineEnding + "）",
                    "success"
                );
                return true;
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    this,
                    "ファイルの保存に失敗しました。\r\n" + ex.Message,
                    APP_TITLE,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return false;
            }
        }

        private void HandleRequestCloseTabs(Dictionary<string, object> msg)
        {
            if (!msg.ContainsKey("tabIds") || msg["tabIds"] == null)
            {
                return;
            }

            IEnumerable rawIds = msg["tabIds"] as IEnumerable;
            if (rawIds == null)
            {
                return;
            }

            if (msg.ContainsKey("tabSnapshots") && msg["tabSnapshots"] is IEnumerable)
            {
                foreach (object item in (IEnumerable)msg["tabSnapshots"])
                {
                    Dictionary<string, object> snap = item as Dictionary<string, object>;
                    if (snap != null)
                    {
                        UpdateTabSnapshotFromMessage(snap);
                    }
                }
            }

            List<string> closedIds = new List<string>();
            foreach (object idObj in rawIds)
            {
                string id = Convert.ToString(idObj);
                TabRecord rec;
                if (!_tabs.TryGetValue(id, out rec))
                {
                    continue;
                }

                if (rec.IsDirty)
                {
                    SendFocusTab(rec.Id);
                    DialogResult result = MessageBox.Show(
                        this,
                        "タブ「" + rec.FileName + "」への変更内容を保存しますか？",
                        APP_TITLE,
                        MessageBoxButtons.YesNoCancel,
                        MessageBoxIcon.Question
                    );

                    if (result == DialogResult.Cancel)
                    {
                        break;
                    }
                    if (result == DialogResult.Yes)
                    {
                        if (!HandleSaveTab(rec.Id, false))
                        {
                            break;
                        }
                    }
                }

                _tabs.Remove(id);
                _tabOrder.Remove(id);
                closedIds.Add(id);
            }

            if (closedIds.Count > 0)
            {
                if (_activeTabId != null && !_tabs.ContainsKey(_activeTabId))
                {
                    _activeTabId = _tabOrder.Count > 0 ? _tabOrder[_tabOrder.Count - 1] : null;
                }

                Dictionary<string, object> confirmPayload = new Dictionary<string, object>();
                confirmPayload["type"] = "confirmCloseTabs";
                confirmPayload["tabIds"] = closedIds.ToArray();
                SendToWebView(confirmPayload);

                if (_tabOrder.Count == 0)
                {
                    HandleNewTab(true);
                }
                else
                {
                    UpdateWindowTitle();
                }
            }
        }

        private void HandleCopyFilePath(string tabId)
        {
            TabRecord rec = GetTabOrActive(tabId);
            if (rec != null && !string.IsNullOrEmpty(rec.FilePath))
            {
                try
                {
                    Clipboard.SetText(rec.FilePath);
                    SendToast("ファイルパスをコピーしました", "info");
                }
                catch
                {
                    // Ignore clipboard error
                }
            }
        }

        private void HandleSetClipboard(string text)
        {
            try
            {
                if (!string.IsNullOrEmpty(text))
                {
                    Clipboard.SetText(text);
                }
            }
            catch
            {
                // Ignore clipboard error
            }
        }

        private void HandleRequestPaste(string tabId)
        {
            try
            {
                if (Clipboard.ContainsText())
                {
                    string raw = Clipboard.GetText();
                    string normalized = EncodingHelper.NormalizeToLf(raw);
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["type"] = "pasteText";
                    payload["tabId"] = tabId;
                    payload["text"] = normalized;
                    SendToWebView(payload);
                }
            }
            catch
            {
                // Ignore clipboard read error
            }
        }

        private void MainForm_FormClosing(object sender, FormClosingEventArgs e)
        {
            for (int i = 0; i < _tabOrder.Count; i++)
            {
                string id = _tabOrder[i];
                TabRecord rec;
                if (!_tabs.TryGetValue(id, out rec) || !rec.IsDirty)
                {
                    continue;
                }

                SendFocusTab(rec.Id);
                DialogResult result = MessageBox.Show(
                    this,
                    "タブ「" + rec.FileName + "」への変更内容を保存しますか？",
                    APP_TITLE,
                    MessageBoxButtons.YesNoCancel,
                    MessageBoxIcon.Question
                );

                if (result == DialogResult.Cancel)
                {
                    e.Cancel = true;
                    return;
                }
                if (result == DialogResult.Yes)
                {
                    if (!HandleSaveTab(rec.Id, false))
                    {
                        e.Cancel = true;
                        return;
                    }
                }
            }
        }

        private void SendToast(string message, string level)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "toast";
            payload["message"] = message;
            payload["level"] = level ?? "info";
            SendToWebView(payload);
        }

        private void SendToWebView(Dictionary<string, object> payload)
        {
            if (_webView != null && _webView.CoreWebView2 != null)
            {
                string json = _json.Serialize(payload);
                _webView.CoreWebView2.PostWebMessageAsJson(json);
            }
        }

        private void UpdateWindowTitle()
        {
            TabRecord active = GetTabOrActive(_activeTabId);
            if (active == null)
            {
                this.Text = APP_TITLE;
                return;
            }

            string prefix = active.IsDirty ? "● " : string.Empty;
            string tabCountBadge = _tabOrder.Count > 1 ? (" [" + _tabOrder.Count + " タブ]") : string.Empty;
            this.Text = prefix + active.FileName + tabCountBadge + " - " + APP_TITLE;
        }

        private static string GetDefaultSampleMarkdown()
        {
            return string.Join("\n", new string[]
            {
                "# MDev Markdown エディタへようこそ",
                "",
                "左側のエディタに **Markdown** を入力すると、右側のビューアーに**リアルタイム**で反映されます。",
                "上部の**メニューバー**や**タブバー**から複数の Markdown ファイルを同時に開いて快適に編集できます。",
                "",
                "- ページ内リンクにも対応：[1. コードブロックへ移動](#1-コードブロックシンタックスハイライト対応) / [3. 表へ移動](#3-表gfm-テーブル配置指定対応)",
                "",
                "---",
                "",
                "## 1. コードブロック（シンタックスハイライト対応）",
                "",
                "```python",
                "import math",
                "",
                "def normal_pdf(x: float, mu: float = 0.0, sigma: float = 1.0) -> float:",
                "    \"\"\"正規分布の確率密度関数を計算します\"\"\"",
                "    coeff = 1.0 / (sigma * math.sqrt(2.0 * math.pi))",
                "    return coeff * math.exp(-0.5 * ((x - mu) / sigma) ** 2)",
                "",
                "print(f\"f(0) = {normal_pdf(0.0):.6f}\")",
                "```",
                "",
                "## 2. 数式（LaTeX / KaTeX 対応）",
                "",
                "文中のインライン数式も自然に記述できます：オイラーの等式 $e^{i\\pi} + 1 = 0$ や、二次方程式の解 $x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$ など。",
                "",
                "独立したブロック数式（`$$ ... $$`）：",
                "",
                "$$",
                "f(x) = \\frac{1}{\\sigma\\sqrt{2\\pi}} \\exp\\left( -\\frac{(x - \\mu)^2}{2\\sigma^2} \\right)",
                "$$",
                "",
                "行列や総和・積分にも対応しています：",
                "",
                "$$",
                "\\mathbf{A} = \\begin{pmatrix}",
                "a_{11} & a_{12} & \\cdots & a_{1n} \\\\",
                "a_{21} & a_{22} & \\cdots & a_{2n} \\\\",
                "\\vdots & \\vdots & \\ddots & \\vdots \\\\",
                "a_{m1} & a_{m2} & \\cdots & a_{mn}",
                "\\end{pmatrix}, \\qquad",
                "\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}",
                "$$",
                "",
                "## 3. 表（GFM テーブル・配置指定対応）",
                "",
                "| 機能 | 対応状況 | ショートカット / 操作方法 | 備考 |",
                "| :--- | :---: | :--- | ---: |",
                "| 複数タブ編集 | ✅ | `+` ボタン / `Ctrl + T` / `Ctrl + Tab` | 複数ファイル同時オープン対応 |",
                "| 検索・置換・行移動 | ✅ | `Ctrl + F` / `Ctrl + H` / `Ctrl + G` | 大文字小文字区別・正規表現対応 |",
                "| 日本語文字コード | ✅ | ステータスバー下部から選択 | UTF-8 / UTF-16 / Shift-JIS / EUC-JP |",
                "| 改行コード指定 | ✅ | ステータスバー下部から選択 | CRLF / LF / CR |",
                "| スクロール同期 | ✅ | ツールバーの「同期」ボタン | 行番号マッピング連動 |",
                "| ファイル保存 | ✅ | `Ctrl + S` / `Ctrl + Shift + S` | 外部変更検知・文字欠損警告付き |",
                "",
                "## 4. タスクリストと引用",
                "",
                "- [x] 左右分割リアルタイムプレビュー",
                "- [x] 複数ファイルのタブ切替・個別 Undo 履歴・個別文字コード保持",
                "- [x] 数式（KaTeX）・表・シンタックスハイライトのオフライン対応",
                "- [ ] `+` ボタンやドラッグ＆ドロップで複数ファイルを開いてみましょう！",
                "",
                "> **ヒント**: エクスプローラーから複数の `.md` ファイルをまとめてドラッグ＆ドロップすると、一気に別々のタブで開けます。"
            });
        }
    }
}
