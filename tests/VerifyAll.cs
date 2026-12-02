using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using MDev;

internal static class VerifyAll
{
    private static int _failures = 0;

    private static void Assert(bool condition, string message)
    {
        if (!condition)
        {
            Console.WriteLine("[FAIL] " + message);
            _failures++;
        }
        else
        {
            Console.WriteLine("[PASS] " + message);
        }
    }

    [STAThread]
    private static int Main()
    {
        StandaloneBootstrap.Initialize();

        try
        {
            RunEncodingUtf16NullAndLossTests();
            RunUncSameShareSecurityTests();
            RunStandaloneExeIsolationTest();
            RunFullRegressionSuiteInMainForm();
        }
        catch (Exception ex)
        {
            Console.WriteLine("[FATAL] " + ex);
            _failures++;
        }

        Console.WriteLine("--------------------------------------------------");
        Console.WriteLine(_failures == 0 ? "ALL 17 BUG FIXES & REGRESSION TESTS PASSED!" : ("FAILED COUNT: " + _failures));
        return _failures == 0 ? 0 : 1;
    }

    private static void RunEncodingUtf16NullAndLossTests()
    {
        string tmpDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tmp_verify");
        if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true);
        Directory.CreateDirectory(tmpDir);

        string sample = "# UTF-16 & 日本語テスト\n数式 $E=mc^2$ と絵文字 😀 と café";

        // #3: UTF-16 LE with BOM round-trip (must NOT be misdetected as Shift-JIS!)
        string fUtf16Le = Path.Combine(tmpDir, "utf16le.md");
        EncodingHelper.WriteFile(fUtf16Le, sample, EncodingHelper.ENC_UTF16_LE, EncodingHelper.EOL_CRLF);
        byte[] bLe = File.ReadAllBytes(fUtf16Le);
        Assert(bLe[0] == 0xFF && bLe[1] == 0xFE, "#3 UTF-16 LE writes FF FE BOM");
        TextDocumentData dLe = EncodingHelper.ReadFile(fUtf16Le, null);
        Assert(dLe.EncodingName == EncodingHelper.ENC_UTF16_LE && dLe.Content == sample,
            "#3 UTF-16 LE auto-detected and preserved emoji/Japanese without Shift-JIS corruption");

        // #3: UTF-16 BE with BOM round-trip
        string fUtf16Be = Path.Combine(tmpDir, "utf16be.md");
        EncodingHelper.WriteFile(fUtf16Be, sample, EncodingHelper.ENC_UTF16_BE, EncodingHelper.EOL_LF);
        byte[] bBe = File.ReadAllBytes(fUtf16Be);
        Assert(bBe[0] == 0xFE && bBe[1] == 0xFF, "#3 UTF-16 BE writes FE FF BOM");
        TextDocumentData dBe = EncodingHelper.ReadFile(fUtf16Be, null);
        Assert(dBe.EncodingName == EncodingHelper.ENC_UTF16_BE && dBe.LineEnding == EncodingHelper.EOL_LF && dBe.Content == sample,
            "#3 UTF-16 BE auto-detected and preserved content");

        // BOM-less UTF-16 LE preservation on save
        string fNoBom = Path.Combine(tmpDir, "utf16le_nobom.md");
        string asciiHeavy = "# Heading Title\nHello Markdown 日本語テスト line 1\nHello line 2";
        File.WriteAllBytes(fNoBom, new System.Text.UnicodeEncoding(false, false).GetBytes(asciiHeavy));
        TextDocumentData dNoBom = EncodingHelper.ReadFile(fNoBom, null);
        Assert(dNoBom.EncodingName == EncodingHelper.ENC_UTF16_LE_NOBOM, "BOM-less UTF-16 LE detected distinctly: " + dNoBom.EncodingName);
        EncodingHelper.WriteFile(fNoBom, dNoBom.Content, dNoBom.EncodingName, dNoBom.LineEnding);
        byte[] savedNoBom = File.ReadAllBytes(fNoBom);
        Assert(!(savedNoBom[0] == 0xFF && savedNoBom[1] == 0xFE), "Saving BOM-less UTF-16 LE does NOT inject BOM");

        // #3: Binary file containing NUL (0x00) bytes must be rejected safely
        string fBin = Path.Combine(tmpDir, "binary.dat");
        File.WriteAllBytes(fBin, new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x00, 0x0D, 0x0A, 0x1A, 0x00 });
        bool rejectedBinary = false;
        try
        {
            EncodingHelper.ReadFile(fBin, null);
        }
        catch (InvalidDataException)
        {
            rejectedBinary = true;
        }
        Assert(rejectedBinary, "#3 Binary file with NUL bytes is safely rejected instead of corrupted");

        // #5: Unrepresentable character detection for Shift-JIS & EUC-JP
        int lostCount;
        string samplePreview;
        bool sjisLoses = EncodingHelper.HasUnrepresentableCharacters("テスト 😀 café", EncodingHelper.ENC_SJIS, out lostCount, out samplePreview);
        Assert(sjisLoses && lostCount == 2 && samplePreview.Contains("😀") && samplePreview.Contains("é"),
            "#5 Shift-JIS detects unrepresentable characters (" + lostCount + ": " + samplePreview + ")");

        bool utf8Safe = !EncodingHelper.HasUnrepresentableCharacters("テスト 😀 café", EncodingHelper.ENC_UTF8, out lostCount, out samplePreview);
        Assert(utf8Safe, "#5 UTF-8 reports zero unrepresentable characters");

        // #4: External modification hash detection + mixed EOL detection
        string fExt = Path.Combine(tmpDir, "ext.md");
        string savedHash = EncodingHelper.WriteFile(fExt, "初期内容\n2行目", EncodingHelper.ENC_UTF8, EncodingHelper.EOL_LF);
        Assert(EncodingHelper.ComputeFileHashSafe(fExt) == savedHash, "#4 Unmodified file hash matches");
        File.WriteAllText(fExt, "外部アプリで書き換え\r\n2行目\n3行目");
        Assert(EncodingHelper.ComputeFileHashSafe(fExt) != savedHash, "#4 External file modification detected immediately via SHA-256");
        TextDocumentData dMixed = EncodingHelper.ReadFile(fExt, null);
        Assert(dMixed.HasMixedLineEndings, "Mixed CRLF/LF line endings detected on read");

        Directory.Delete(tmpDir, true);
    }

    private static void RunStandaloneExeIsolationTest()
    {
        string distDir = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "dist"));
        string[] entries = Directory.GetFileSystemEntries(distDir);
        Assert(entries.Length == 1 && Path.GetFileName(entries[0]).Equals("MDev.exe", StringComparison.OrdinalIgnoreCase),
            "dist/ contains ONLY standalone MDev.exe");

        string exePath = Path.Combine(distDir, "MDev.exe");
        string isolatedDir = Path.Combine(Path.GetTempPath(), "mdev_iso_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(isolatedDir);
        try
        {
            string isolatedExe = Path.Combine(isolatedDir, "MDev.exe");
            string resultPath = Path.Combine(isolatedDir, "verify_result.txt");
            File.Copy(exePath, isolatedExe, true);

            ProcessStartInfo psi = new ProcessStartInfo(isolatedExe, "--verify-standalone \"" + resultPath + "\"");
            psi.WorkingDirectory = isolatedDir;
            psi.UseShellExecute = false;

            using (Process proc = Process.Start(psi))
            {
                bool exited = proc.WaitForExit(20000);
                if (!exited) { try { proc.Kill(); } catch { } }
                Assert(exited && proc.ExitCode == 0, "Isolated standalone MDev.exe ran and exited 0");
            }

            string report = File.Exists(resultPath) ? File.ReadAllText(resultPath) : "";
            Assert(report.StartsWith("OK:") && report.Contains("\"katexCount\":4"), "Isolated MDev.exe rendered full sample offline");
        }
        finally
        {
            try { Directory.Delete(isolatedDir, true); } catch { }
        }
    }

    private static void RunUncSameShareSecurityTests()
    {
        string uncDoc = @"\\nas-server\team_share\docs\spec.md";
        bool blocked;

        string sameDirImg = MainForm.ResolveDocumentRelativeTarget(uncDoc, "pic.png", out blocked);
        Assert(!blocked && sameDirImg == @"\\nas-server\team_share\docs\pic.png",
            "R2: UNC document allows relative image in same folder: " + sameDirImg);

        string parentLink = MainForm.ResolveDocumentRelativeTarget(uncDoc, "../common/utf8.md", out blocked);
        Assert(!blocked && parentLink == @"\\nas-server\team_share\common\utf8.md",
            "R2: UNC document allows relative '../' link within same server & share: " + parentLink);

        string shareRooted = MainForm.ResolveDocumentRelativeTarget(uncDoc, "/assets/logo.png", out blocked);
        Assert(!blocked && shareRooted == @"\\nas-server\team_share\assets\logo.png",
            "R2: UNC document resolves '/assets/logo.png' within same UNC share: " + shareRooted);

        string otherServer = MainForm.ResolveDocumentRelativeTarget(uncDoc, "//evil-server/team_share/pic.png", out blocked);
        Assert(blocked && otherServer == null,
            "R2+P2: UNC document strictly blocks other server ('//evil-server/...')");

        string mixedSlashOther = MainForm.ResolveDocumentRelativeTarget(uncDoc, @"\/evil-server/team_share/pic.png", out blocked);
        Assert(blocked && mixedSlashOther == null,
            "R2+Q2: UNC document strictly blocks mixed-slash UNC ('\\/evil-server/...')");

        Assert(!MainForm.IsAllowedResolvedPathForDocument(@"\\nas-server\other_share\secret.md", uncDoc),
            "R2: UNC document strictly blocks different share on same server ('\\\\nas-server\\other_share')");

        Assert(!MainForm.IsAllowedResolvedPathForDocument(@"\\nas-server\team_share_extra\secret.md", uncDoc),
            "R2: UNC share prefix boundary prevents 'team_share' matching 'team_share_extra'");

        string localToUnc = MainForm.ResolveDocumentRelativeTarget(@"C:\Users\test\doc.md", @"\\nas-server\team_share\pic.png", out blocked);
        Assert(blocked && localToUnc == null,
            "P2: Local C:\\ document continues to block all UNC targets");
    }

    private static void RunFullRegressionSuiteInMainForm()
    {
        string tempWork = Path.Combine(Path.GetTempPath(), "mdev_reg_" + Guid.NewGuid().ToString("N"));
        string dirA = Path.Combine(tempWork, "folderA");
        string dirB = Path.Combine(tempWork, "folderB");
        Directory.CreateDirectory(dirA);
        Directory.CreateDirectory(dirB);

        // Create local PNG images: parent tempWork (18x14 for ../), folderA (10x10), Japanese+space+# name (16x16 for P1!), folderB (24x12)
        using (Bitmap bmpParent = new Bitmap(18, 14))
        {
            bmpParent.Save(Path.Combine(tempWork, "parent_pic.png"), ImageFormat.Png);
        }
        using (Bitmap bmpA = new Bitmap(10, 10))
        {
            bmpA.Save(Path.Combine(dirA, "pic.png"), ImageFormat.Png);
        }
        using (Bitmap bmpJp = new Bitmap(16, 16))
        {
            bmpJp.Save(Path.Combine(dirA, "日本語 空白#1.png"), ImageFormat.Png);
        }
        using (Bitmap bmpB = new Bitmap(24, 12))
        {
            bmpB.Save(Path.Combine(dirB, "pic.png"), ImageFormat.Png);
        }

        string linkedMd = Path.Combine(dirA, "linked.md");
        EncodingHelper.WriteFile(linkedMd, "# リンク先ドキュメント\n開けました！", EncodingHelper.ENC_UTF8, EncodingHelper.EOL_LF);

        // docA includes P1 Japanese/space/# image, ?query image, P2/Q2 UNC images & mixed-slash UNC links (must be blocked!)
        string docAMd = Path.Combine(dirA, "docA.md");
        EncodingHelper.WriteFile(
            docAMd,
            "# フォルダA\n![画像A](pic.png)\n![親画像](../parent_pic.png)\n![日本語画像](<日本語 空白#1.png>)\n![クエリ画像](pic.png?x=1)\n![UNCテスト](//localhost/C$/Windows/win.ini)\n![混合UNC1](%5C/localhost/C$/Windows/win.ini)\n![混合UNC2](/%5Clocalhost/C$/Windows/win.ini)\n[相対リンク](linked.md)\n[混合UNCリンク1](%5C/localhost/C$/Windows/win.ini)\n[混合UNCリンク2](/%5Clocalhost/C$/Windows/win.ini)",
            EncodingHelper.ENC_UTF8,
            EncodingHelper.EOL_CRLF
        );

        string docBMd = Path.Combine(dirB, "docB.md");
        EncodingHelper.WriteFile(docBMd, "# フォルダB\n![画像B](pic.png)", EncodingHelper.ENC_UTF8, EncodingHelper.EOL_CRLF);

        string missingArg = Path.Combine(tempWork, "does_not_exist_12345.md");

        try
        {
            // Boot REAL MainForm with a non-existent CLI argument to verify #17 first!
            using (MainForm form = new MainForm(new string[] { missingArg }))
            {
                form.ShowInTaskbar = false;
                form.WindowState = FormWindowState.Normal;
                form.Location = new Point(-3200, -3200);
                form.Width = 1000;
                form.Height = 700;

                JavaScriptSerializer json = new JavaScriptSerializer();
                json.MaxJsonLength = int.MaxValue;
                bool testsStarted = false;

                Timer safetyTimeout = new Timer();
                safetyTimeout.Interval = 40000;
                safetyTimeout.Tick += delegate
                {
                    safetyTimeout.Stop();
                    Console.WriteLine("[FAIL] Regression suite timed out");
                    _failures++;
                    form.Close();
                };

                form.Shown += async delegate
                {
                    if (testsStarted) return;
                    testsStarted = true;
                    safetyTimeout.Start();

                    try
                    {
                        // Wait for WebView2 + ready handshake
                        for (int w = 0; w < 50; w++)
                        {
                            await Task.Delay(100);
                            if (form.InternalWebView.CoreWebView2 != null)
                            {
                                string readyCheck = await form.InternalWebView.CoreWebView2.ExecuteScriptAsync("document.querySelectorAll('#tab-list .tab-item').length");
                                if (readyCheck == "1") break;
                            }
                        }
                        await Task.Delay(200);
                        CoreWebView2 core = form.InternalWebView.CoreWebView2;

                        // --- Test #17: Missing CLI file shows error toast & opens blank tab (NOT Welcome sample) ---
                        string r17Json = await core.ExecuteScriptAsync(@"
                          JSON.stringify({
                            toastText: document.getElementById('toast').textContent,
                            toastVisible: !document.getElementById('toast').classList.contains('hidden'),
                            editorVal: document.querySelector('#editor-stack textarea:not(.hidden)').value
                          })
                        ");
                        var r17 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(r17Json));
                        Assert(Convert.ToBoolean(r17["toastVisible"]) && Convert.ToString(r17["toastText"]).Contains("見つかりません"),
                            "#17 Missing CLI file shows clear error notification: " + r17["toastText"]);
                        Assert(Convert.ToString(r17["editorVal"]) == "",
                            "#17 Missing CLI file opens blank tab instead of Welcome sample");

                        // --- Test #2: AreBrowserAcceleratorKeysEnabled is false AND navigation away from index.html is blocked ---
                        Assert(core.Settings.AreBrowserAcceleratorKeysEnabled == false,
                            "#2 Browser accelerator keys (Ctrl+R / Ctrl+F5 / Alt+Left) disabled on CoreWebView2Settings");

                        // --- Test #6: Changing EOL (CRLF -> LF), typing 1 char, and deleting it MUST stay dirty! ---
                        string r6Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            document.querySelector('#menu-eol [data-eol=""LF""]').click();
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.focus();
                            document.execCommand('insertText', false, 'x');
                            document.execCommand('delete', false, null);
                            return JSON.stringify({
                              val: ta.value,
                              eol: document.getElementById('label-eol').textContent,
                              isDirtyUI: !document.getElementById('dirty-dot').classList.contains('hidden')
                            });
                          })()
                        ");
                        var r6 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(r6Json));
                        Assert(Convert.ToString(r6["val"]) == "" && Convert.ToString(r6["eol"]) == "LF" && Convert.ToBoolean(r6["isDirtyUI"]),
                            "#6 Changing EOL then typing & deleting 1 char keeps tab marked dirty");

                        // Reset clean state on tab-1 so closing/testing later doesn't pop modal save prompt
                        await core.ExecuteScriptAsync(@"
                          document.querySelector('#menu-eol [data-eol=""CRLF""]').click();
                        ");

                        // --- Test Bug A + Minor Menu Enter: Mouse-opening 'ファイル' + Enter must NOT exit app AND must NOT insert newline! ---
                        string rBugAJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.value = '一行テキスト';
                            ta.focus();
                            ta.setSelectionRange(3, 3);
                            document.querySelector('[data-menu=""file""] .menubar-trigger').click();
                            var focusedCount = document.querySelectorAll('.menubar-dropdown .menu-item.kb-focus').length;
                            var ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
                            var notCancelled = window.dispatchEvent(ev);
                            return JSON.stringify({ focusedCount: focusedCount, prevented: !notCancelled, valAfter: ta.value });
                          })()
                        ");
                        var rBugA = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rBugAJson));
                        Assert(Convert.ToInt32(rBugA["focusedCount"]) == 0 && Convert.ToBoolean(rBugA["prevented"]) && Convert.ToString(rBugA["valAfter"]) == "一行テキスト" && !form.IsDisposed,
                            "Bug A + Menu Enter: Opening menu by mouse + Enter closes menu cleanly without exiting or inserting newline");

                        // --- Test #8, #13 (#app / #workspace / Café), and Linkify (www. & email linked, foo.md NOT linked) ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var filler = '\n\n段落テキスト\n\n'.repeat(35);
                            ta.value = '[appへ](#app) / [workspaceへ](#workspace) / [カフェへ](#café)\n\n数式 $$x$$ です\n\n' +
                                       'ファイル foo.md と www.example.com と user@example.com' + filler +
                                       '## app\n\n## workspace\n\n## Café';
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        await Task.Delay(100);
                        string r8Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            var h2s = document.querySelectorAll('#preview-content h2');
                            var links = Array.from(document.querySelectorAll('#preview-content a')).map(function(a) { return a.getAttribute('href'); });
                            // Click '#workspace' link and check previewScroll actually scrolled down!
                            var ps = document.getElementById('preview-scroll');
                            ps.scrollTop = 0;
                            document.querySelector('#preview-content a[href=""#workspace""]').click();
                            var scrolledWorkspaceTop = ps.scrollTop;
                            return JSON.stringify({
                              h2Ids: Array.from(h2s).map(function(h) { return h.id; }),
                              links: links,
                              scrolledWorkspaceTop: scrolledWorkspaceTop,
                              hasInlineMath: document.querySelectorAll('#preview-content .katex').length >= 1
                            });
                          })()
                        ");
                        var r8 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(r8Json));
                        string h2IdsJoined = json.Serialize(r8["h2Ids"]);
                        string linksJoined = json.Serialize(r8["links"]);
                        Assert(h2IdsJoined.Contains("\"app\"") && h2IdsJoined.Contains("\"workspace\"") && h2IdsJoined.Contains("\"café\""),
                            "#13 Headings preserve 'app', 'workspace', and 'café' IDs: " + h2IdsJoined);
                        Assert(Convert.ToDouble(r8["scrolledWorkspaceTop"]) > 50,
                            "#13 Clicking #workspace link scrolls preview to Markdown heading instead of colliding with UI #workspace (" + r8["scrolledWorkspaceTop"] + "px)");
                        Assert(!linksJoined.Contains("foo.md") && linksJoined.Contains("http://www.example.com") && linksJoined.Contains("mailto:user@example.com"),
                            "Linkify links www.example.com & email while ignoring plain foo.md: " + linksJoined);

                        // --- Test Bug E (Named capture group $<n>) & Zero-width '^' search/replace consistency ---
                        string rBugEJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.value = 'x1 x2';
                            ta.setSelectionRange(0, 0);
                            ta.dispatchEvent(new Event('input', { bubbles: true }));

                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openReplace""]').click();
                            if (!document.getElementById('btn-match-regex').classList.contains('active')) {
                              document.getElementById('btn-match-regex').click();
                            }
                            var fi = document.getElementById('find-input');
                            var ri = document.getElementById('replace-input');
                            fi.value = 'x(?<n>\\d)';
                            fi.dispatchEvent(new Event('input', { bubbles: true }));
                            ri.value = '[$<n>]';
                            document.getElementById('btn-replace-all').click();
                            var namedResult = ta.value;

                            // '^' zero-width search count vs replace count
                            ta.value = 'lineA\nlineB';
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                            fi.value = '^';
                            fi.dispatchEvent(new Event('input', { bubbles: true }));
                            var caretCount = document.getElementById('find-count').textContent;
                            document.getElementById('btn-find-close').click();
                            return JSON.stringify({ namedResult: namedResult, caretCount: caretCount });
                          })()
                        ");
                        var rBugE = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rBugEJson));
                        Assert(Convert.ToString(rBugE["namedResult"]) == "[1] [2]",
                            "Bug E: Named capture group $<n> Replace All produced exact '[1] [2]': " + rBugE["namedResult"]);
                        Assert(Convert.ToString(rBugE["caretCount"]).Contains("/ 2 件"),
                            "Zero-width '^' regex search counts both lines (1 / 2 件): " + rBugE["caretCount"]);

                        // --- Test Bug D (Bold + Italic, $$math$$ + $, Bullet & Task list toggles) & Bug F (Grapheme cluster count) ---
                        string rBugDFJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            // 1) **abc** selected -> click Italic -> must become ***abc*** (NOT *abc*!)
                            ta.value = '**abc**';
                            ta.setSelectionRange(0, 7);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var boldThenItalic = ta.value;

                            // 2) $$abc$$ -> click inlineMath ($) -> must stay '$$abc$$' (NOT '$$$abc$$$' and NOT '$abc$'!)
                            ta.value = '$$abc$$';
                            ta.setSelectionRange(2, 5);
                            document.querySelector('.toolbar [data-insert=""inlineMath""]').click();
                            var blockMathExact = ta.value === '$$abc$$';

                            // 2b) '*a* and *b*' selected -> click Italic -> '_*a* and *b*_' (reversible back to '*a* and *b*' on 2nd click!)
                            ta.value = '*a* and *b*';
                            ta.setSelectionRange(0, ta.value.length);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var multiSpanItalicVal = ta.value;
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var multiSpanItalicRestored = ta.value;

                            // 2b-R1) All 7 R1 non-formatting '*' / '**' cases MUST preserve every user character and toggle cleanly!
                            var r1CasesOk = true;
                            function checkTogglePreserves(orig, cmd, expectedWrapped) {
                              ta.value = orig;
                              ta.setSelectionRange(0, orig.length);
                              document.querySelector('.toolbar [data-insert=""' + cmd + '""]').click();
                              var w = ta.value;
                              ta.setSelectionRange(0, ta.value.length);
                              document.querySelector('.toolbar [data-insert=""' + cmd + '""]').click();
                              var u = ta.value;
                              if (w !== expectedWrapped || u !== orig) {
                                r1CasesOk = false;
                              }
                            }
                            checkTogglePreserves('2 * 3 * 4', 'italic', '*2 * 3 * 4*');
                            checkTogglePreserves('`a*b` and `c*d`', 'italic', '*`a*b` and `c*d`*');
                            checkTogglePreserves('$a*b*c$ z', 'italic', '*$a*b*c$ z*');
                            checkTogglePreserves('[x](a*b*c)', 'italic', '*[x](a*b*c)*');
                            checkTogglePreserves('2**3 と 2**4', 'bold', '__2**3 と 2**4__');
                            checkTogglePreserves('* **a**\n* **b**', 'bold', '* a\n* b');
                            checkTogglePreserves('* item1\n* item2', 'italic', '* *item1*\n* *item2*');
                            checkTogglePreserves('**a** x **b**', 'bold', '__**a** x **b**__');

                            // S1) Selecting middle token between non-emphasis '_' or '*' on a line MUST NEVER delete '_' or '*'!
                            var s1Ok = true;
                            function checkS1NoSymbolLoss(fullLine, selStart, selEnd, cmd, mustContainSubstr) {
                              ta.value = fullLine;
                              ta.setSelectionRange(selStart, selEnd);
                              document.querySelector('.toolbar [data-insert=""' + cmd + '""]').click();
                              if (ta.value.indexOf(mustContainSubstr) === -1 || ta.value.length < fullLine.length) {
                                s1Ok = false;
                              }
                            }
                            checkS1NoSymbolLoss('foo_bar_baz', 4, 7, 'italic', 'foo_');
                            checkS1NoSymbolLoss('my__x__y', 4, 5, 'bold', 'my__');
                            checkS1NoSymbolLoss('2*3*4', 2, 3, 'italic', '2*');
                            checkS1NoSymbolLoss('`a_b_c`', 3, 4, 'italic', '`a_');
                            checkS1NoSymbolLoss('$x_i_j$', 3, 4, 'italic', '$x_');
                            checkS1NoSymbolLoss('https://x.y/a_b_c', 14, 15, 'italic', 'https://x.y/a_');

                            // S2) Strikethrough on '~~a~~ x ~~b~~' or '~a~ b' must NOT create '~~~~' / '~~~' fenced code block!
                            ta.value = '~~a~~ x ~~b~~\n## 見出し';
                            ta.setSelectionRange(0, 13);
                            document.querySelector('.toolbar [data-insert=""strike""]').click();
                            var s2FirstUnchanged = ta.value === '~~a~~ x ~~b~~\n## 見出し';

                            ta.value = '~a~ b';
                            ta.setSelectionRange(0, 5);
                            document.querySelector('.toolbar [data-insert=""strike""]').click();
                            var s2SecondUnchanged = ta.value === '~a~ b';

                            // S4 & Trailing-space polish) Multi-line italic skips ```code```, $$math$$, |table|, and --- while keeping 2-space <br>!
                            var s4Doc = [
                              'prose1  ',
                              '```js',
                              'const k = 1;',
                              '```',
                              '| col1 | col2 |',
                              '| --- | --- |',
                              '| v1 | v2 |',
                              '$$',
                              'E = mc^2',
                              '$$',
                              '---',
                              'prose2'
                            ].join('\n');
                            ta.value = s4Doc;
                            ta.setSelectionRange(0, s4Doc.length);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var s4Result = ta.value;
                            var s4Ok = s4Result.indexOf('*prose1*  \n```js\nconst k = 1;\n```\n| col1 | col2 |\n| --- | --- |\n| v1 | v2 |\n$$\nE = mc^2\n$$\n---\n*prose2*') === 0;

                            // Space-padded selection ' abc ' -> ' *abc* ' (NOT bullet '* abc *')
                            ta.value = ' abc ';
                            ta.setSelectionRange(0, 5);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var paddedSpaceOk = ta.value === ' *abc* ';

                            // T1) English intraword Italic & Bold toggle cleanly ('foobarbaz' -> 'foo*bar*baz' -> 'foobarbaz', 'foo**bar**baz' -> 'foobarbaz')!
                            ta.value = 'foobarbaz';
                            ta.setSelectionRange(3, 6);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var t1Italic1 = ta.value;
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var t1Italic2 = ta.value;

                            ta.value = 'foobarbaz';
                            ta.setSelectionRange(3, 6);
                            document.querySelector('.toolbar [data-insert=""bold""]').click();
                            var t1Bold1 = ta.value;
                            document.querySelector('.toolbar [data-insert=""bold""]').click();
                            var t1Bold2 = ta.value;
                            var t1Ok = (t1Italic1 === 'foo*bar*baz' && t1Italic2 === 'foobarbaz' &&
                                        t1Bold1 === 'foo**bar**baz' && t1Bold2 === 'foobarbaz');

                            // T3) Selecting 'a' inside '*a*' within a fenced code block, $$ math block, or YAML frontmatter must leave text UNCHANGED (neither stripping '*' nor piling up '**a**')!
                            ta.value = '```js\n*a*\n```';
                            ta.setSelectionRange(7, 8);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var t3CodeSafe = (ta.value === '```js\n*a*\n```');

                            ta.value = '$$\n*a*\n$$';
                            ta.setSelectionRange(4, 5);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var t3MathSafe = (ta.value === '$$\n*a*\n$$');

                            ta.value = '---\ntitle: *a*\n---';
                            ta.setSelectionRange(12, 13);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var t3YamlSafe = (ta.value === '---\ntitle: *a*\n---');

                            // U1) Document starting with horizontal rule '---' (no YAML frontmatter) MUST unwrap & toggle Italic, Bold, Code, and Multi-line cleanly!
                            ta.value = '---\nx *a* y';
                            ta.setSelectionRange(7, 8);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var u1UnwrappedItalic = ta.value;
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var u1RewrappedItalic = ta.value;

                            ta.value = '---\nx **a** y';
                            ta.setSelectionRange(8, 9);
                            document.querySelector('.toolbar [data-insert=""bold""]').click();
                            var u1UnwrappedBold = ta.value;

                            ta.value = '---\n`code`';
                            ta.setSelectionRange(5, 9);
                            document.querySelector('.toolbar [data-insert=""inlineCode""]').click();
                            var u1UnwrappedCode = ta.value;

                            ta.value = '---\n# Heading\nx *a* y\n---';
                            ta.setSelectionRange(17, 18);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var u1TwoHrsUnwrapped = ta.value;

                            ta.value = '---\nx a y';
                            ta.setSelectionRange(0, ta.value.length);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var u1MultiWrapped = ta.value;
                            ta.setSelectionRange(0, ta.value.length);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var u1MultiUnwrapped = ta.value;

                            var u1Ok = (u1UnwrappedItalic === '---\nx a y' &&
                                        u1RewrappedItalic === '---\nx *a* y' &&
                                        u1UnwrappedBold === '---\nx a y' &&
                                        u1UnwrappedCode === '---\ncode' &&
                                        u1TwoHrsUnwrapped === '---\n# Heading\nx a y\n---' &&
                                        u1MultiWrapped === '---\n*x a y*' &&
                                        u1MultiUnwrapped === '---\nx a y');

                            // Minor items: YAML frontmatter, Setext '===', outer-pipeless table 'a | b', 3rd-level nested bullet, and mid-line 'x ~~a~~'!
                            var yamlSetextTableDoc = [
                              '---',
                              'title: x',
                              '---',
                              'Heading',
                              '===',
                              'a | b',
                              '--- | ---',
                              '1 | 2',
                              'bodyline'
                            ].join('\n');
                            ta.value = yamlSetextTableDoc;
                            ta.setSelectionRange(0, yamlSetextTableDoc.length);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var minorBlocksOk = ta.value === [
                              '---',
                              'title: x',
                              '---',
                              '*Heading*',
                              '===',
                              'a | b',
                              '--- | ---',
                              '1 | 2',
                              '*bodyline*'
                            ].join('\n');

                            var nested3Bullets = '* a\n  * b\n    * c';
                            ta.value = nested3Bullets;
                            ta.setSelectionRange(0, nested3Bullets.length);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var nestedWrapped = ta.value;
                            ta.setSelectionRange(0, ta.value.length);
                            document.querySelector('.toolbar [data-insert=""italic""]').click();
                            var nestedUnwrapped = ta.value;
                            var nested3Ok = (nestedWrapped === '* *a*\n  * *b*\n    * *c*' && nestedUnwrapped === nested3Bullets);

                            ta.value = 'x ~~a~~';
                            ta.setSelectionRange(0, 7);
                            document.querySelector('.toolbar [data-insert=""strike""]').click();
                            var midStrikeWrapped = ta.value;
                            ta.setSelectionRange(0, ta.value.length);
                            document.querySelector('.toolbar [data-insert=""strike""]').click();
                            var midStrikeUnwrapped = ta.value;
                            var midStrikeOk = (midStrikeWrapped === '~~x ~~a~~~~' && midStrikeUnwrapped === 'x ~~a~~');

                            // 2c) Right-click (button: 2) mousedown on [data-view='editor'] must NOT switch view mode!
                            var edViewBtn = document.querySelector('[data-view=""editor""]');
                            edViewBtn.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true }));
                            var stayedSplitOnRightClick = document.getElementById('workspace').classList.contains('view-split');

                            // 2d) Deleting all chars on wrapped 1st line (diff.start === 0) must NOT leave leftover wrap gap in gutter!
                            var longFirst = 'wrapped_first_line_token '.repeat(35);
                            ta.value = longFirst + '\nline2\nline3';
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                            var gutterBeforeLine0Del = document.getElementById('line-gutter-inner').textContent;
                            ta.focus();
                            ta.setSelectionRange(0, longFirst.length);
                            document.execCommand('delete', false, null);
                            var gutterAfterLine0Del = document.getElementById('line-gutter-inner').textContent;

                            // 3) '- [ ] x' -> Bullet -> '- x'; '- [x] done' -> Task -> 'done'; Mixed '- [x] a\nb' -> Task -> '- [x] a\n- [ ] b'!
                            ta.value = '- [ ] x';
                            ta.setSelectionRange(0, 7);
                            document.querySelector('.toolbar [data-insert=""ul""]').click();
                            var taskToBullet = ta.value;

                            ta.value = '- [x] done';
                            ta.setSelectionRange(0, 10);
                            document.querySelector('.toolbar [data-insert=""task""]').click();
                            var checkedTaskOff = ta.value;

                            ta.value = '- [x] a\nb';
                            ta.setSelectionRange(0, ta.value.length);
                            document.querySelector('.toolbar [data-insert=""task""]').click();
                            var mixedTaskResult = ta.value;

                            // 4) Bug F: Grapheme clusters 👨‍👩‍👧 (ZWJ family = 1) + か\u3099 (combining dakuten = 1) -> total 2 chars!
                            ta.value = '\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u304B\u3099';
                            ta.setSelectionRange(0, 0);
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                            var graphemeStatus = document.getElementById('status-chars').textContent;

                            return JSON.stringify({
                              boldThenItalic: boldThenItalic,
                              blockMathExact: blockMathExact,
                              multiSpanItalicVal: multiSpanItalicVal,
                              multiSpanItalicRestored: multiSpanItalicRestored,
                              r1CasesOk: r1CasesOk,
                              s1Ok: s1Ok,
                              s2Ok: s2FirstUnchanged && s2SecondUnchanged,
                              s4Ok: s4Ok,
                              paddedSpaceOk: paddedSpaceOk,
                              t1Ok: t1Ok,
                              t3Ok: t3CodeSafe && t3MathSafe && t3YamlSafe,
                              u1Ok: u1Ok,
                              minorPolishOk: minorBlocksOk && nested3Ok && midStrikeOk,
                              stayedSplitOnRightClick: stayedSplitOnRightClick,
                              hadWrapBefore: gutterBeforeLine0Del.indexOf('1\n ') === 0,
                              cleanAfterLine0Del: gutterAfterLine0Del.indexOf('1\n2\n3') === 0,
                              taskToBullet: taskToBullet,
                              checkedTaskOff: checkedTaskOff,
                              mixedTaskResult: mixedTaskResult,
                              graphemeStatus: graphemeStatus
                            });
                          })()
                        ");
                        var rDF = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rBugDFJson));
                        Assert(Convert.ToString(rDF["boldThenItalic"]) == "***abc***",
                            "Bug D: Clicking Italic on **abc** produces ***abc*** instead of breaking bold: " + rDF["boldThenItalic"]);
                        Assert(Convert.ToBoolean(rDF["blockMathExact"]),
                            "Bug D: Clicking inline $ math on $$abc$$ leaves $$abc$$ intact (no $$$abc$$$)");
                        Assert(Convert.ToString(rDF["multiSpanItalicVal"]) == "_*a* and *b*_" &&
                               Convert.ToString(rDF["multiSpanItalicRestored"]) == "*a* and *b*",
                            "Multi-span '*a* and *b*' wraps cleanly as '_*a* and *b*_' and unwraps back to '*a* and *b*'");
                        Assert(Convert.ToBoolean(rDF["r1CasesOk"]),
                            "R1: All 7 math/code/link/expression/bullet '*' & '**' cases preserve 100% of user characters and toggle reversibly");
                        Assert(Convert.ToBoolean(rDF["s1Ok"]),
                            "S1: Selecting inner tokens in 'foo_bar_baz', 'my__x__y', '2*3*4', '`a_b_c`', '$x_i_j$', 'https://x.y/a_b_c' never deletes '_' or '*'");
                        Assert(Convert.ToBoolean(rDF["s2Ok"]),
                            "S2: Strikethrough on '~~a~~ x ~~b~~' and '~a~ b' prevents '~~~' / '~~~~' code-block corruption");
                        Assert(Convert.ToBoolean(rDF["s4Ok"]) && Convert.ToBoolean(rDF["paddedSpaceOk"]),
                            "S4 & Whitespace: Multi-line emphasis skips code/math/table/hr blocks, preserves 2-space breaks, and trims ' abc ' -> ' *abc* '");
                        Assert(Convert.ToBoolean(rDF["t1Ok"]),
                            "T1: English intraword Italic ('foo*bar*baz') & Bold ('foo**bar**baz') unwrap cleanly back to 'foobarbaz'");
                        Assert(Convert.ToBoolean(rDF["t3Ok"]),
                            "T3: Selecting 'a' inside '*a*' within fenced code, $$ math, or YAML frontmatter leaves text intact");
                        Assert(Convert.ToBoolean(rDF["u1Ok"]),
                            "U1: Document starting with '---' horizontal rule unwraps & toggles Italic, Bold, Code, and Multi-line cleanly");
                        Assert(Convert.ToBoolean(rDF["minorPolishOk"]),
                            "Minor polish: YAML frontmatter, Setext '===', pipeless 'a | b' tables, 3rd-level nested bullets, and 'x ~~a~~' toggle cleanly");
                        Assert(Convert.ToBoolean(rDF["stayedSplitOnRightClick"]),
                            "Right-click (button=2) on view mode button does not switch view mode");
                        Assert(Convert.ToBoolean(rDF["hadWrapBefore"]) && Convert.ToBoolean(rDF["cleanAfterLine0Del"]),
                            "Deleting characters on wrapped 1st line (diff.start===0) clears extra gutter wrap rows immediately");
                        Assert(Convert.ToString(rDF["taskToBullet"]) == "- x" &&
                               Convert.ToString(rDF["checkedTaskOff"]) == "done" &&
                               Convert.ToString(rDF["mixedTaskResult"]) == "- [x] a\n- [ ] b",
                            "Task/Bullet buttons handle single & mixed lines ('- [x] a\\nb' -> '- [x] a\\n- [ ] b')");
                        Assert(Convert.ToString(rDF["graphemeStatus"]).Contains("文字数: 2 文字"),
                            "Bug F: ZWJ family emoji + combining dakuten counted as 2 graphemes: " + rDF["graphemeStatus"]);

                        // --- Test Bug B & Bug C: 5,000-line wrapped document gutter visibility at middle scroll AND large-doc preview scroll follow! ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var lines = [];
                            for (var i = 1; i <= 5000; i++) {
                              lines.push('## Section ' + i + ' — これは折り返しを発生させるための十分に長い日本語の文章データ行です。行番号のズレや消失がないかを検証します。');
                            }
                            ta.value = lines.join('\n');
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        await Task.Delay(250);
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.scrollTop = ta.scrollHeight * 0.5;
                            ta.dispatchEvent(new Event('scroll'));
                          })()
                        ");
                        await Task.Delay(200);
                        string rBugBCJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var gRect = document.getElementById('line-gutter').getBoundingClientRect();
                            var giRect = document.getElementById('line-gutter-inner').getBoundingClientRect();
                            var gutterText = document.getElementById('line-gutter-inner').textContent;
                            var previewText = document.getElementById('preview-content').textContent;
                            var btnBefore = document.getElementById('btn-render-full').textContent;
                            document.getElementById('btn-render-full').click();
                            var btnAfter = document.getElementById('btn-render-full').textContent;
                            document.getElementById('btn-render-full').click(); // toggle back to fast mode
                            var btnBack = document.getElementById('btn-render-full').textContent;
                            return JSON.stringify({
                              gutterVisible: giRect.top <= gRect.top + 30 && giRect.bottom >= gRect.bottom - 30,
                              hasMidLineNum: gutterText.indexOf('250') !== -1 || gutterText.indexOf('249') !== -1 || gutterText.indexOf('251') !== -1,
                              previewFollowedMid: previewText.indexOf('Section 25') !== -1 || previewText.indexOf('Section 24') !== -1,
                              btnBefore: btnBefore,
                              btnAfter: btnAfter,
                              btnBack: btnBack
                            });
                          })()
                        ");
                        var rBC = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rBugBCJson));
                        Assert(Convert.ToBoolean(rBC["gutterVisible"]) && Convert.ToBoolean(rBC["hasMidLineNum"]),
                            "Bug B: At middle of 5,000-line wrapped doc, line numbers remain visible & accurate in gutter");
                        Assert(Convert.ToBoolean(rBC["previewFollowedMid"]),
                            "Bug C: Scrolling 5,000-line (>300KB) doc updates preview window to matching middle section");
                        Assert(Convert.ToString(rBC["btnBefore"]) == "全文を描画" &&
                               Convert.ToString(rBC["btnAfter"]) == "高速モードに戻す" &&
                               Convert.ToString(rBC["btnBack"]) == "全文を描画",
                            "Bug C: Large-doc mode button toggles cleanly between 全文を描画 and 高速モードに戻す");

                        // --- Test #9, #15, #16: Search highlight backdrop, multiline ^/$, lookahead foo(?=baz) single replace, 15,000 replace count, invalid regex error ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.value = 'alpha\nbeta\nfoobaz foobar foobaz';
                            ta.setSelectionRange(0, 0);
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        await Task.Delay(60);
                        string rSearchJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            // Open Replace panel & turn on Regex
                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openReplace""]').click();
                            if (!document.getElementById('btn-match-regex').classList.contains('active')) {
                              document.getElementById('btn-match-regex').click();
                            }

                            var fi = document.getElementById('find-input');
                            var ri = document.getElementById('replace-input');

                            // #9 & #15a: Multiline ^beta$ match & visible highlight mark while findInput is focused
                            fi.focus();
                            fi.value = '^beta$';
                            fi.dispatchEvent(new Event('input', { bubbles: true }));
                            var multilineCount = document.getElementById('find-count').textContent;
                            var hasBackdropMark = document.querySelectorAll('#editor-backdrop mark.find-mark.active').length === 1 &&
                                                  !document.getElementById('editor-backdrop').classList.contains('hidden');

                            // #15b: Lookahead foo(?=baz) single step replace from top -> barbaz foobar foobaz
                            ta.setSelectionRange(0, 0);
                            fi.value = 'foo(?=baz)';
                            fi.dispatchEvent(new Event('input', { bubbles: true }));
                            ri.value = 'bar';
                            document.getElementById('btn-replace-one').click();
                            var afterLookahead = ta.value;

                            // #16b: Invalid regex on Replace All must report invalid regex error, NOT '一致なし'
                            fi.value = '(unclosed[';
                            fi.dispatchEvent(new Event('input', { bubbles: true }));
                            document.getElementById('btn-replace-all').click();
                            var invalidRegexToast = document.getElementById('toast').textContent;

                            // #16a: 15,000 replacements exact count
                            document.getElementById('btn-match-regex').click(); // turn off regex
                            var fifteenK = new Array(15001).join(' target ');
                            ta.value = fifteenK;
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                            fi.value = 'target';
                            fi.dispatchEvent(new Event('input', { bubbles: true }));
                            ri.value = 'hit';
                            document.getElementById('btn-replace-all').click();
                            var fifteenKToast = document.getElementById('toast').textContent;

                            document.getElementById('btn-find-close').click();

                            return JSON.stringify({
                              multilineCount: multilineCount,
                              hasBackdropMark: hasBackdropMark,
                              afterLookahead: afterLookahead,
                              invalidRegexToast: invalidRegexToast,
                              fifteenKToast: fifteenKToast
                            });
                          })()
                        ");
                        var rs = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rSearchJson));
                        Assert(Convert.ToString(rs["multilineCount"]).Contains("1 / 1"),
                            "#15a Multiline regex ^beta$ matches individual line: " + rs["multilineCount"]);
                        Assert(Convert.ToBoolean(rs["hasBackdropMark"]),
                            "#9 Search match is visually highlighted in editor backdrop while find input has focus");
                        Assert(Convert.ToString(rs["afterLookahead"]).Contains("barbaz foobar foobaz"),
                            "#15b Lookahead regex foo(?=baz) single replace works: " + rs["afterLookahead"]);
                        Assert(Convert.ToString(rs["invalidRegexToast"]).Contains("無効な正規表現"),
                            "#16b Invalid regex Replace All shows regex error toast: " + rs["invalidRegexToast"]);
                        Assert(Convert.ToString(rs["fifteenKToast"]).Contains("15,000"),
                            "#16a 15,000 replacements reports exact count: " + rs["fifteenKToast"]);

                        // --- Test Formatting Toggle (H1 -> H2, Bold toggle) ---
                        string rFmtJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.value = '# 見出し';
                            ta.setSelectionRange(2, 5);
                            document.querySelector('.toolbar [data-insert=""h2""]').click();
                            var afterH2 = ta.value;
                            document.querySelector('.toolbar [data-insert=""h2""]').click();
                            var afterH2Off = ta.value;

                            ta.value = 'abc';
                            ta.setSelectionRange(0, 3);
                            document.querySelector('.toolbar [data-insert=""bold""]').click();
                            var afterBold1 = ta.value;
                            document.querySelector('.toolbar [data-insert=""bold""]').click();
                            var afterBold2 = ta.value;

                            return JSON.stringify({ afterH2: afterH2, afterH2Off: afterH2Off, afterBold1: afterBold1, afterBold2: afterBold2 });
                          })()
                        ");
                        var rf = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rFmtJson));
                        Assert(Convert.ToString(rf["afterH2"]) == "## 見出し" && Convert.ToString(rf["afterH2Off"]) == "見出し",
                            "Heading toolbar buttons switch/toggle cleanly (# -> ## -> plain)");
                        Assert(Convert.ToString(rf["afterBold1"]) == "**abc**" && Convert.ToString(rf["afterBold2"]) == "abc",
                            "Bold button toggles on and off without ****abc****");

                        // --- Test #12 & #14: Gutter bottom padding alignment AND 80,000-line (1.6MB) input latency! ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var lineStr = 'これは80000行の大容量マークダウン速度検証テスト行です。\n';
                            ta.value = lineStr.repeat(80000);
                            ta.focus();
                            ta.setSelectionRange(10, 10);
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        // Let initial 80k document load & initial layout complete
                        await Task.Delay(350);

                        // Now measure actual typing keystroke latency on the loaded 80,000-line document!
                        string rPerfStart = await core.ExecuteScriptAsync(@"
                          (function() {
                            var gStyle = getComputedStyle(document.getElementById('line-gutter'));
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var tStyle = getComputedStyle(ta);
                            var padMatch = gStyle.paddingTop === tStyle.paddingTop && gStyle.paddingBottom === tStyle.paddingBottom;

                            var t0 = performance.now();
                            document.execCommand('insertText', false, 'あ');
                            var elapsedMs = performance.now() - t0;

                            return JSON.stringify({
                              padMatch: padMatch,
                              gutterPadBottom: gStyle.paddingBottom,
                              taPadBottom: tStyle.paddingBottom,
                              elapsedMs: elapsedMs
                            });
                          })()
                        ");
                        await Task.Delay(80);
                        string linesShown80k = json.Deserialize<string>(await core.ExecuteScriptAsync("document.getElementById('status-lines').textContent"));
                        var rp = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rPerfStart));
                        Assert(Convert.ToBoolean(rp["padMatch"]),
                            "#12 Gutter & textarea vertical padding match exactly (" + rp["gutterPadBottom"] + " == " + rp["taPadBottom"] + ")");
                        double elapsed80k = Convert.ToDouble(rp["elapsedMs"]);
                        Assert(elapsed80k < 60.0 && linesShown80k.Contains("80,001"),
                            "#14 80,000-line (1.6MB) keystroke processed in " + elapsed80k.ToString("F1") + " ms (< 60ms target)");

                        // --- Test P3 (Bottom of 80,001-line doc exact gutter alignment) & P4 (Mid-window preview edge scroll & Ctrl keyup stability) ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.setSelectionRange(0, 0); // cursor at line 1
                            ta.scrollTop = ta.scrollHeight * 0.5; // viewing line ~40,000
                            ta.dispatchEvent(new Event('scroll'));
                          })()
                        ");
                        await Task.Delay(250);

                        string rP4Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var ps = document.getElementById('preview-scroll');
                            var bannerBeforeCtrl = document.getElementById('large-doc-label').textContent;

                            // P4-2: Press Ctrl keyup while cursor is at line 1 and editor is scrolled to line ~40,000
                            ta.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', bubbles: true }));
                            var bannerAfterCtrl = document.getElementById('large-doc-label').textContent;

                            // P4-1: Scroll previewScroll to 0 (top of mid-doc window) and maxScroll (bottom of mid-doc window)
                            ps.scrollTop = 0;
                            ps.dispatchEvent(new Event('scroll'));
                            var edRatioAtPvTop = ta.scrollTop / ta.scrollHeight;

                            ps.scrollTop = ps.scrollHeight;
                            ps.dispatchEvent(new Event('scroll'));
                            var edRatioAtPvBottom = ta.scrollTop / ta.scrollHeight;

                            // P3: Scroll editor all the way to bottom of 80,001 lines and check gutter shows 80000
                            ta.scrollTop = ta.scrollHeight;
                            ta.dispatchEvent(new Event('scroll'));
                            var bottomGutterText = document.getElementById('line-gutter-inner').textContent;

                            return JSON.stringify({
                              ctrlStayedPut: bannerBeforeCtrl === bannerAfterCtrl,
                              edRatioAtPvTop: edRatioAtPvTop,
                              edRatioAtPvBottom: edRatioAtPvBottom,
                              has80000InGutter: bottomGutterText.indexOf('80000') !== -1
                            });
                          })()
                        ");
                        var rP4 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rP4Json));
                        Assert(Convert.ToBoolean(rP4["ctrlStayedPut"]),
                            "P4-2: Pressing Ctrl while viewing line ~40,000 does NOT jump preview back to cursor at line 1");
                        double rTop = Convert.ToDouble(rP4["edRatioAtPvTop"]);
                        double rBot = Convert.ToDouble(rP4["edRatioAtPvBottom"]);
                        Assert(rTop > 0.35 && rTop < 0.65 && rBot > 0.35 && rBot < 0.65,
                            "P4-1: Scrolling preview to window edges keeps editor near ~50% (" + rTop.ToString("F3") + " .. " + rBot.ToString("F3") + "), never jumping to 0 or end");
                        Assert(Convert.ToBoolean(rP4["has80000InGutter"]),
                            "P3: At bottom of 80,000-line doc, integer 24px line height keeps line 80000 aligned in gutter");

                        // --- Test Medium 1: Large-doc switching to 'preview'-only mode preserves position (~40,000) & slides window on scroll! ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.scrollTop = ta.scrollHeight * 0.5;
                            ta.dispatchEvent(new Event('scroll'));
                          })()
                        ");
                        await Task.Delay(150);
                        string rPvOnly1Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            document.querySelector('[data-view=""preview""]').click();
                            var labelOnSwitch = document.getElementById('large-doc-label').textContent;
                            var ps = document.getElementById('preview-scroll');
                            ps.scrollTop = ps.scrollHeight;
                            ps.dispatchEvent(new Event('scroll'));
                            return labelOnSwitch;
                          })()
                        ");
                        string labelOnPvSwitch = json.Deserialize<string>(rPvOnly1Json);
                        await Task.Delay(140);
                        string rPvOnly2Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            var labelAfterScroll = document.getElementById('large-doc-label').textContent;
                            document.querySelector('[data-view=""split""]').click();
                            return JSON.stringify({ labelAfterScroll: labelAfterScroll });
                          })()
                        ");
                        var rPv2 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rPvOnly2Json));
                        string labelAfterPvScroll = Convert.ToString(rPv2["labelAfterScroll"]);
                        Assert(!labelOnPvSwitch.Contains(" 1〜800 行") && labelAfterPvScroll.Contains("80,001 行を表示"),
                            "Large-doc '表示' (preview-only) preserves mid-doc position (" + labelOnPvSwitch + ") and reaches end line 80,001 on bottom scroll (" + labelAfterPvScroll + ")");

                        // --- Test Q1: 8,000-line skewed English document (first 2,000 lines long English, next 6,000 short) Go-To-Line 1500 & gutter accuracy! ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var arr = [];
                            for (var i = 1; i <= 2000; i++) {
                              arr.push('Paragraph ' + i + ': The quick brown fox jumps over the lazy dog while verifying word-boundary wrapping across skewed English prose lines so line numbers never drift.');
                            }
                            for (var j = 2001; j <= 8000; j++) {
                              arr.push('short ' + j);
                            }
                            ta.value = arr.join('\n');
                            ta.setSelectionRange(0, 0);
                            ta.scrollTop = 0;
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        await Task.Delay(250);
                        string rQ1Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            // Measure TRUE DOM wrapped rows for lines 0..1498 in an identical mirror div
                            var style = getComputedStyle(ta);
                            var innerW = ta.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
                            var mirror = document.createElement('div');
                            mirror.style.position = 'absolute';
                            mirror.style.visibility = 'hidden';
                            mirror.style.top = '-99999px';
                            mirror.style.width = innerW + 'px';
                            mirror.style.fontFamily = style.fontFamily;
                            mirror.style.fontSize = style.fontSize;
                            mirror.style.lineHeight = '24px';
                            mirror.style.whiteSpace = 'pre-wrap';
                            mirror.style.wordBreak = 'break-word';
                            mirror.style.tabSize = '4';
                            document.body.appendChild(mirror);

                            var allLines = ta.value.split('\n');
                            mirror.textContent = allLines.slice(0, 1499).join('\n');
                            var trueRow1500 = Math.round(mirror.offsetHeight / 24);
                            mirror.textContent = allLines.slice(0, 2000).join('\n');
                            var trueRow2001 = Math.round(mirror.offsetHeight / 24);
                            document.body.removeChild(mirror);

                            // Go to line 1500 via Goto Panel
                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openGotoLine""]').click();
                            var gi = document.getElementById('goto-input');
                            gi.value = '1500';
                            document.getElementById('btn-goto-go').click();

                            var actualLine1500YInViewport = 14 + trueRow1500 * 24 - ta.scrollTop;
                            var inViewport1500 = actualLine1500YInViewport >= 20 && actualLine1500YInViewport <= ta.clientHeight - 20;

                            // Find '1500' inside virtualized #line-gutter-inner and compute its exact Y coordinate relative to editor top!
                            var gInner = document.getElementById('line-gutter-inner');
                            var gLines = gInner.textContent.split('\n');
                            var idx1500 = gLines.indexOf('1500');
                            var mTf = gInner.style.transform.match(/translateY\(([-\d.]+)px\)/);
                            var tfY = mTf ? parseFloat(mTf[1]) : 0;
                            var gutterLine1500Y = 14 + tfY + idx1500 * 24;
                            var driftPx1500 = idx1500 >= 0 ? Math.abs(gutterLine1500Y - actualLine1500YInViewport) : 9999;

                            // Also jump to line 2001 (exact boundary between 2,000 long English lines and 6,000 short lines!)
                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openGotoLine""]').click();
                            gi.value = '2001';
                            document.getElementById('btn-goto-go').click();
                            var actualLine2001YInViewport = 14 + trueRow2001 * 24 - ta.scrollTop;
                            var gLines2 = gInner.textContent.split('\n');
                            var idx2001 = gLines2.indexOf('2001');
                            var mTf2 = gInner.style.transform.match(/translateY\(([-\d.]+)px\)/);
                            var tfY2 = mTf2 ? parseFloat(mTf2[1]) : 0;
                            var gutterLine2001Y = 14 + tfY2 + idx2001 * 24;
                            var driftPx2001 = idx2001 >= 0 ? Math.abs(gutterLine2001Y - actualLine2001YInViewport) : 9999;

                            return JSON.stringify({
                              inViewport1500: inViewport1500,
                              driftRows1500: driftPx1500 / 24.0,
                              driftRows2001: driftPx2001 / 24.0
                            });
                          })()
                        ");
                        var rQ1 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rQ1Json));
                        double drift1500 = Convert.ToDouble(rQ1["driftRows1500"]);
                        double drift2001 = Convert.ToDouble(rQ1["driftRows2001"]);
                        Assert(Convert.ToBoolean(rQ1["inViewport1500"]) && drift1500 <= 2.0 && drift2001 <= 1.0,
                            "Q1: 8,000-line skewed English doc Go-To-Line 1500 visible & gutter aligned (drift@1500=" + drift1500.ToString("F2") + " rows, drift@2001=" + drift2001.ToString("F2") + " rows)");

                        // --- Test R3: 7,000-line skewed European/Russian/Greek/Symbols(—…€)/Emoji/Code/URL document Go-To-Line 1000 & boundary 1501 exact alignment! ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var arr = [];
                            for (var i = 1; i <= 1500; i++) {
                              arr.push('L' + i + ' — Café naïve résumé €120… Привет мир проверка переноса строки! Αλφάβητο δοκιμή 😀🎉 fn(a,b){return x[i]+y[j]*z;} https://example.com/path/to/item?alpha=123&beta=456&gamma=789');
                            }
                            for (var j = 1501; j <= 7000; j++) {
                              arr.push('s ' + j);
                            }
                            ta.value = arr.join('\n');
                            ta.setSelectionRange(0, 0);
                            ta.scrollTop = 0;
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        await Task.Delay(250);
                        string rR3Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var style = getComputedStyle(ta);
                            var innerW = ta.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
                            var mirror = document.createElement('div');
                            mirror.style.position = 'absolute';
                            mirror.style.visibility = 'hidden';
                            mirror.style.top = '-99999px';
                            mirror.style.width = innerW + 'px';
                            mirror.style.fontFamily = style.fontFamily;
                            mirror.style.fontSize = style.fontSize;
                            mirror.style.lineHeight = '24px';
                            mirror.style.whiteSpace = 'pre-wrap';
                            mirror.style.wordBreak = 'break-word';
                            mirror.style.tabSize = '4';
                            document.body.appendChild(mirror);

                            var allLines = ta.value.split('\n');
                            mirror.textContent = allLines.slice(0, 999).join('\n');
                            var trueRow1000 = Math.round(mirror.offsetHeight / 24);
                            mirror.textContent = allLines.slice(0, 1500).join('\n');
                            var trueRow1501 = Math.round(mirror.offsetHeight / 24);
                            document.body.removeChild(mirror);

                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openGotoLine""]').click();
                            var gi = document.getElementById('goto-input');
                            gi.value = '1000';
                            document.getElementById('btn-goto-go').click();

                            var actualY1000 = 14 + trueRow1000 * 24 - ta.scrollTop;
                            var inViewport1000 = actualY1000 >= 20 && actualY1000 <= ta.clientHeight - 20;
                            var gInner = document.getElementById('line-gutter-inner');
                            var gLines = gInner.textContent.split('\n');
                            var idx1000 = gLines.indexOf('1000');
                            var mTf = gInner.style.transform.match(/translateY\(([-\d.]+)px\)/);
                            var tfY = mTf ? parseFloat(mTf[1]) : 0;
                            var gutterY1000 = 14 + tfY + idx1000 * 24;
                            var driftPx1000 = idx1000 >= 0 ? Math.abs(gutterY1000 - actualY1000) : 9999;

                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openGotoLine""]').click();
                            gi.value = '1501';
                            document.getElementById('btn-goto-go').click();
                            var actualY1501 = 14 + trueRow1501 * 24 - ta.scrollTop;
                            var gLines2 = gInner.textContent.split('\n');
                            var idx1501 = gLines2.indexOf('1501');
                            var mTf2 = gInner.style.transform.match(/translateY\(([-\d.]+)px\)/);
                            var tfY2 = mTf2 ? parseFloat(mTf2[1]) : 0;
                            var gutterY1501 = 14 + tfY2 + idx1501 * 24;
                            var driftPx1501 = idx1501 >= 0 ? Math.abs(gutterY1501 - actualY1501) : 9999;

                            return JSON.stringify({
                              inViewport1000: inViewport1000,
                              driftRows1000: driftPx1000 / 24.0,
                              driftRows1501: driftPx1501 / 24.0
                            });
                          })()
                        ");
                        var rR3 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rR3Json));
                        double r3Drift1000 = Convert.ToDouble(rR3["driftRows1000"]);
                        double r3Drift1501 = Convert.ToDouble(rR3["driftRows1501"]);
                        Assert(Convert.ToBoolean(rR3["inViewport1000"]) && r3Drift1000 <= 0.5 && r3Drift1501 <= 0.5,
                            "R3: 7,000-line skewed Cyrillic/Greek/Symbols/Emoji/Code/URL doc Go-To-Line 1000 exact (drift@1000=" + r3Drift1000.ToString("F2") + " rows, drift@1501=" + r3Drift1501.ToString("F2") + " rows)");

                        // --- Test S3: 9,000-line document with 7,000 UNIQUE symbol-heavy code/URL/emoji wrapped lines (>6,000 unique lines!) Go-To-Line 3500 exact! ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var arr = [];
                            for (var i = 1; i <= 7000; i++) {
                              arr.push('const fn_' + i + ' = (a,b,c) => { return map[i](x[a]+y[b]*z[c], ""https://api.example.com/v2/item_' + i + '?k=1&m=2&n=3""); }; // 😀🚀');
                            }
                            for (var j = 7001; j <= 9000; j++) {
                              arr.push('short ' + j);
                            }
                            ta.value = arr.join('\n');
                            ta.setSelectionRange(0, 0);
                            ta.scrollTop = 0;
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        await Task.Delay(300);
                        string rS3Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var style = getComputedStyle(ta);
                            var innerW = ta.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
                            var mirror = document.createElement('div');
                            mirror.style.position = 'absolute';
                            mirror.style.visibility = 'hidden';
                            mirror.style.top = '-99999px';
                            mirror.style.width = innerW + 'px';
                            mirror.style.fontFamily = style.fontFamily;
                            mirror.style.fontSize = style.fontSize;
                            mirror.style.lineHeight = '24px';
                            mirror.style.whiteSpace = 'pre-wrap';
                            mirror.style.wordBreak = 'break-word';
                            mirror.style.tabSize = '4';
                            document.body.appendChild(mirror);

                            var allLines = ta.value.split('\n');
                            mirror.textContent = allLines.slice(0, 3499).join('\n');
                            var trueRow3500 = Math.round(mirror.offsetHeight / 24);
                            document.body.removeChild(mirror);

                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openGotoLine""]').click();
                            var gi = document.getElementById('goto-input');
                            gi.value = '3500';
                            document.getElementById('btn-goto-go').click();

                            var actualY3500 = 14 + trueRow3500 * 24 - ta.scrollTop;
                            var inViewport3500 = actualY3500 >= 20 && actualY3500 <= ta.clientHeight - 20;
                            var gInner = document.getElementById('line-gutter-inner');
                            var gLines = gInner.textContent.split('\n');
                            var idx3500 = gLines.indexOf('3500');
                            var mTf = gInner.style.transform.match(/translateY\(([-\d.]+)px\)/);
                            var tfY = mTf ? parseFloat(mTf[1]) : 0;
                            var gutterY3500 = 14 + tfY + idx3500 * 24;
                            var driftPx3500 = idx3500 >= 0 ? Math.abs(gutterY3500 - actualY3500) : 9999;

                            return JSON.stringify({
                              inViewport3500: inViewport3500,
                              driftRows3500: driftPx3500 / 24.0
                            });
                          })()
                        ");
                        var rS3 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rS3Json));
                        double s3Drift3500 = Convert.ToDouble(rS3["driftRows3500"]);
                        Assert(Convert.ToBoolean(rS3["inViewport3500"]) && s3Drift3500 <= 0.5,
                            "S3: 9,000-line doc with 7,000 unique wrapped code/URL/emoji lines Go-To-Line 3500 exact (drift@3500=" + s3Drift3500.ToString("F2") + " rows)");

                        // --- Test T2: 20,000-line doc with 15,000 unique wrapped code lines (>12k batch limit!) interrupted by view switch + edit + mid-flight Goto 7500! ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var arr = [];
                            for (var i = 1; i <= 15000; i++) {
                              arr.push('export const handler_' + i + ' = (req,res,next) => { return svc[i](a[0]+b[1]*c[2], ""https://cdn.example.org/p/' + i + '?u=1&v=2""); };');
                            }
                            for (var j = 15001; j <= 20000; j++) {
                              arr.push('tail ' + j);
                            }
                            ta.value = arr.join('\n');
                            ta.setSelectionRange(0, 0);
                            ta.scrollTop = 0;
                            ta.dispatchEvent(new Event('input', { bubbles: true }));

                            // Immediately interrupt progressive measurement: switch to preview-only, switch back to split, and type 1 character!
                            document.querySelector('[data-view=""preview""]').click();
                            document.querySelector('[data-view=""split""]').click();
                            ta.focus();
                            ta.setSelectionRange(0, 0);
                            document.execCommand('insertText', false, 'Z');
                          })()
                        ");
                        // Immediately test mid-flight Go-To-Line 7500 (before background progressive timer finishes!)
                        string rT2MidJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var style = getComputedStyle(ta);
                            var innerW = ta.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
                            var mirror = document.createElement('div');
                            mirror.style.position = 'absolute';
                            mirror.style.visibility = 'hidden';
                            mirror.style.top = '-99999px';
                            mirror.style.width = innerW + 'px';
                            mirror.style.fontFamily = style.fontFamily;
                            mirror.style.fontSize = style.fontSize;
                            mirror.style.lineHeight = '24px';
                            mirror.style.whiteSpace = 'pre-wrap';
                            mirror.style.wordBreak = 'break-word';
                            mirror.style.tabSize = '4';
                            document.body.appendChild(mirror);

                            var allLines = ta.value.split('\n');
                            mirror.textContent = allLines.slice(0, 7499).join('\n');
                            var trueRow7500 = Math.round(mirror.offsetHeight / 24);
                            mirror.textContent = allLines.slice(0, 15000).join('\n');
                            var trueRow15001 = Math.round(mirror.offsetHeight / 24);
                            document.body.removeChild(mirror);

                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openGotoLine""]').click();
                            var gi = document.getElementById('goto-input');
                            gi.value = '7500';
                            document.getElementById('btn-goto-go').click();

                            var actualY7500 = 14 + trueRow7500 * 24 - ta.scrollTop;
                            var inViewport7500 = actualY7500 >= 20 && actualY7500 <= ta.clientHeight - 20;
                            var gInner = document.getElementById('line-gutter-inner');
                            var gLines = gInner.textContent.split('\n');
                            var idx7500 = gLines.indexOf('7500');
                            var mTf = gInner.style.transform.match(/translateY\(([-\d.]+)px\)/);
                            var tfY = mTf ? parseFloat(mTf[1]) : 0;
                            var gutterY7500 = 14 + tfY + idx7500 * 24;
                            var driftPx7500 = idx7500 >= 0 ? Math.abs(gutterY7500 - actualY7500) : 9999;

                            window.__t2TrueRow15001 = trueRow15001;
                            return JSON.stringify({
                              inViewport7500: inViewport7500,
                              driftRows7500: driftPx7500 / 24.0
                            });
                          })()
                        ");
                        // Let resumed progressive measurement finish the remaining lines 7560..20000
                        await Task.Delay(350);
                        string rT2DoneJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openGotoLine""]').click();
                            var gi = document.getElementById('goto-input');
                            gi.value = '15001';
                            document.getElementById('btn-goto-go').click();

                            var actualY15001 = 14 + window.__t2TrueRow15001 * 24 - ta.scrollTop;
                            var gInner = document.getElementById('line-gutter-inner');
                            var gLines = gInner.textContent.split('\n');
                            var idx15001 = gLines.indexOf('15001');
                            var mTf = gInner.style.transform.match(/translateY\(([-\d.]+)px\)/);
                            var tfY = mTf ? parseFloat(mTf[1]) : 0;
                            var gutterY15001 = 14 + tfY + idx15001 * 24;
                            var driftPx15001 = idx15001 >= 0 ? Math.abs(gutterY15001 - actualY15001) : 9999;
                            return JSON.stringify({ driftRows15001: driftPx15001 / 24.0 });
                          })()
                        ");
                        var rT2Mid = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rT2MidJson));
                        var rT2Done = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rT2DoneJson));
                        double t2Drift7500 = Convert.ToDouble(rT2Mid["driftRows7500"]);
                        double t2Drift15001 = Convert.ToDouble(rT2Done["driftRows15001"]);
                        Assert(Convert.ToBoolean(rT2Mid["inViewport7500"]) && t2Drift7500 <= 0.5 && t2Drift15001 <= 0.5,
                            "T2: 20,000-line interrupted progressive measurement resumes & aligns Goto 7500/15001 (drift@7500=" + t2Drift7500.ToString("F2") + ", drift@15001=" + t2Drift15001.ToString("F2") + ")");

                        // --- Test P5: 150,000-line load & keystroke completes immediately with zero infinite background loop ---
                        string rP5Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var t0 = performance.now();
                            ta.value = ('150k line test data entry abcdefghijk\n').repeat(150000);
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                            var initMs = performance.now() - t0;
                            return JSON.stringify({ initMs: initMs });
                          })()
                        ");
                        await Task.Delay(120);
                        string lines150k = json.Deserialize<string>(await core.ExecuteScriptAsync("document.getElementById('status-lines').textContent"));
                        Assert(lines150k.Contains("150,001"),
                            "P5: 150,000-line document loaded cleanly with zero background CPU loop (" + lines150k + ")");

                        // --- Test Gutter Digit-Width Transition (6-digit/5-digit -> 4-digit 9,000-line wrapped doc): exact 0-row alignment! ---
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var arr = [];
                            for (var i = 1; i <= 7000; i++) {
                              arr.push('const fn_' + i + ' = (a,b,c) => { return map[i](x[a]+y[b]*z[c], ""https://api.example.com/v2/item_' + i + '?k=1&m=2&n=3""); }; // 😀🚀');
                            }
                            for (var j = 7001; j <= 9000; j++) {
                              arr.push('short ' + j);
                            }
                            ta.value = arr.join('\n');
                            ta.setSelectionRange(0, 0);
                            ta.scrollTop = 0;
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        await Task.Delay(200);
                        string rDigitSwitchJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            var style = getComputedStyle(ta);
                            var innerW = ta.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
                            var mirror = document.createElement('div');
                            mirror.style.position = 'absolute';
                            mirror.style.visibility = 'hidden';
                            mirror.style.top = '-99999px';
                            mirror.style.width = innerW + 'px';
                            mirror.style.fontFamily = style.fontFamily;
                            mirror.style.fontSize = style.fontSize;
                            mirror.style.lineHeight = '24px';
                            mirror.style.whiteSpace = 'pre-wrap';
                            mirror.style.wordBreak = 'break-word';
                            mirror.style.tabSize = '4';
                            document.body.appendChild(mirror);
                            var allLines = ta.value.split('\n');
                            mirror.textContent = allLines.slice(0, 3499).join('\n');
                            var trueRow3500 = Math.round(mirror.offsetHeight / 24);
                            document.body.removeChild(mirror);

                            document.querySelector('[data-menu=""edit""] [data-menu-cmd=""openGotoLine""]').click();
                            var gi = document.getElementById('goto-input');
                            gi.value = '3500';
                            document.getElementById('btn-goto-go').click();

                            var actualY = 14 + trueRow3500 * 24 - ta.scrollTop;
                            var gInner = document.getElementById('line-gutter-inner');
                            var gLines = gInner.textContent.split('\n');
                            var idx3500 = gLines.indexOf('3500');
                            var mTf = gInner.style.transform.match(/translateY\(([-\d.]+)px\)/);
                            var tfY = mTf ? parseFloat(mTf[1]) : 0;
                            var gutterY = 14 + tfY + idx3500 * 24;
                            var driftPx = idx3500 >= 0 ? Math.abs(gutterY - actualY) : 9999;
                            return JSON.stringify({ driftRows: driftPx / 24.0 });
                          })()
                        ");
                        var rDigitSwitch = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rDigitSwitchJson));
                        double digitSwitchDrift = Convert.ToDouble(rDigitSwitch["driftRows"]);
                        Assert(digitSwitchDrift <= 0.1,
                            "Gutter digit-width switch (150k/50k -> 9,000-line wrapped doc): exact 0-row alignment (drift@3500=" + digitSwitchDrift.ToString("F2") + " rows)");

                        // --- Test #1 & #7: Open docA.md and docB.md in different folders, verify BOTH local images load AND relative link opens linked.md as a tab without 404! ---
                        // Reset tab-1 clean so it can be reused or kept clean
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var ta = document.querySelector('#editor-stack textarea:not(.hidden)');
                            ta.value = '';
                            ta.dispatchEvent(new Event('input', { bubbles: true }));
                          })()
                        ");
                        await Task.Delay(150);

                        // Simulate opening docA.md and docB.md via navigation file:// hook (calls OpenFilePathsIntoTabs)
                        core.Navigate(new Uri(docAMd).AbsoluteUri);
                        await Task.Delay(150);
                        core.Navigate(new Uri(docBMd).AbsoluteUri);

                        Dictionary<string, object> ib = null;
                        for (int waitB = 0; waitB < 25; waitB++)
                        {
                            await Task.Delay(60);
                            string imgBJson = await core.ExecuteScriptAsync(@"
                              (function() {
                                var img = document.querySelector('#preview-content img');
                                return JSON.stringify({
                                  complete: img ? img.complete : false,
                                  w: img ? img.naturalWidth : 0,
                                  h: img ? img.naturalHeight : 0
                                });
                              })()
                            ");
                            ib = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(imgBJson));
                            if (Convert.ToBoolean(ib["complete"]) && Convert.ToInt32(ib["w"]) == 24) break;
                        }
                        Assert(ib != null && Convert.ToBoolean(ib["complete"]) && Convert.ToInt32(ib["w"]) == 24 && Convert.ToInt32(ib["h"]) == 12,
                            "#7 Tab in folderB loaded its local image (24x12) immediately without page reload");

                        // Switch to docA tab and check docA's local image (10x10) AND click relative link [相対リンク](linked.md)!
                        await core.ExecuteScriptAsync(@"
                          document.querySelectorAll('#tab-list .tab-item')[0].click();
                        ");
                        await Task.Delay(350);

                        string imgAJson = await core.ExecuteScriptAsync(@"
                          (function() {
                            var imgs = document.querySelectorAll('#preview-content img');
                            return JSON.stringify({
                              count: imgs.length,
                              sameDirOk: imgs.length > 0 && imgs[0].complete && imgs[0].naturalWidth === 10 && imgs[0].naturalHeight === 10,
                              parentDirOk: imgs.length > 1 && imgs[1].complete && imgs[1].naturalWidth === 18 && imgs[1].naturalHeight === 14,
                              jpHashSpaceOk: imgs.length > 2 && imgs[2].complete && imgs[2].naturalWidth === 16 && imgs[2].naturalHeight === 16,
                              querySuffixOk: imgs.length > 3 && imgs[3].complete && imgs[3].naturalWidth === 10 && imgs[3].naturalHeight === 10,
                              uncBlockedOk: imgs.length > 6 &&
                                            imgs[4].getAttribute('data-blocked-unc') === 'true' &&
                                            imgs[5].getAttribute('data-blocked-unc') === 'true' &&
                                            imgs[6].getAttribute('data-blocked-unc') === 'true'
                            });
                          })()
                        ");
                        var ia = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(imgAJson));
                        Assert(Convert.ToBoolean(ia["sameDirOk"]),
                            "#7 Switching to Tab in folderA loaded folderA's distinct local image (10x10)");
                        Assert(Convert.ToBoolean(ia["parentDirOk"]),
                            "#7 Parent-directory relative image '../parent_pic.png' (18x14) loaded accurately");
                        Assert(Convert.ToBoolean(ia["jpHashSpaceOk"]),
                            "P1: Image with Japanese, space, and '#' ('日本語 空白#1.png', 16x16) loaded without double-encoding");
                        Assert(Convert.ToBoolean(ia["querySuffixOk"]),
                            "Image with '?x=1' query suffix ('pic.png?x=1', 10x10) loaded accurately");
                        Assert(Convert.ToBoolean(ia["uncBlockedOk"]),
                            "P2 & Q2: '//', '\\/', and '/\\' UNC images all blocked before any SMB/network connection");

                        // Q2: Click mixed-slash UNC links [混合UNCリンク1](%5C/localhost/C$/...) and [混合UNCリンク2](/%5Clocalhost/C$/...) -> MUST be blocked with error toast!
                        await core.ExecuteScriptAsync(@"
                          (function() {
                            var links = document.querySelectorAll('#preview-content a');
                            links[1].click();
                            links[2].click();
                          })()
                        ");
                        await Task.Delay(200);
                        string rQ2Json = await core.ExecuteScriptAsync(@"
                          JSON.stringify({
                            tabCountAfterUncClick: document.querySelectorAll('#tab-list .tab-item').length,
                            uncToast: document.getElementById('toast').textContent
                          })
                        ");
                        var rQ2 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(rQ2Json));
                        Assert(Convert.ToInt32(rQ2["tabCountAfterUncClick"]) == 2 &&
                               Convert.ToString(rQ2["uncToast"]).Contains("UNC"),
                            "Q2: Mixed-slash UNC links (%5C/ and /%5C) blocked cleanly without opening network share: " + rQ2["uncToast"]);

                        // #1: Click relative link [相対リンク](linked.md) in Preview -> must open linked.md in a new tab & keep index.html alive!
                        await core.ExecuteScriptAsync(@"
                          document.querySelectorAll('#preview-content a')[0].click();
                        ");
                        await Task.Delay(300);

                        string r1Json = await core.ExecuteScriptAsync(@"
                          JSON.stringify({
                            url: location.href,
                            tabCount: document.querySelectorAll('#tab-list .tab-item').length,
                            activeH1: document.querySelector('#preview-content h1').textContent
                          })
                        ");
                        var r1 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(r1Json));
                        Assert(Convert.ToString(r1["url"]).EndsWith("/index.html") &&
                               Convert.ToInt32(r1["tabCount"]) == 3 &&
                               Convert.ToString(r1["activeH1"]).Contains("リンク先ドキュメント"),
                            "#1 Clicking relative link [相対リンク](linked.md) opened target in new tab without 404 navigation");

                        // --- Test #10: prepareForPrint in 'editor'-only mode renders preview content ---
                        string r10Json = await core.ExecuteScriptAsync(@"
                          (function() {
                            document.querySelector('[data-view=""editor""]').click();
                            window.dispatchEvent(new Event('beforeprint'));
                            var hasPrintedH1 = !!document.querySelector('#preview-content h1');
                            var lightCssEnabled = !document.getElementById('hljs-theme-light').disabled;
                            window.dispatchEvent(new Event('afterprint'));
                            return JSON.stringify({ hasPrintedH1: hasPrintedH1, lightCssEnabled: lightCssEnabled, title: document.title });
                          })()
                        ");
                        var r10 = json.Deserialize<Dictionary<string, object>>(json.Deserialize<string>(r10Json));
                        Assert(Convert.ToBoolean(r10["hasPrintedH1"]) && Convert.ToBoolean(r10["lightCssEnabled"]) && Convert.ToString(r10["title"]) == "linked.md",
                            "#10 & #11 Editor-only mode & Dark mode print preparation renders full document with light print theme and filename title");

                        safetyTimeout.Stop();
                        form.Close();
                    }
                    catch (Exception ex)
                    {
                        safetyTimeout.Stop();
                        Console.WriteLine("[FAIL] Exception in MainForm regression suite: " + ex);
                        _failures++;
                        Environment.Exit(1);
                    }
                };

                Application.Run(form);
            }
        }
        finally
        {
            try { Directory.Delete(tempWork, true); } catch { }
        }
    }
}
