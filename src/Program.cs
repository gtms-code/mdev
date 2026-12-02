using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Windows.Forms;

[assembly: AssemblyTitle("MDev Markdown Editor")]
[assembly: AssemblyDescription("Standalone Single-EXE Multi-Tab Split-Pane Markdown Editor")]
[assembly: AssemblyProduct("MDev Markdown Editor")]
[assembly: AssemblyVersion("1.10.0.0")]
[assembly: AssemblyFileVersion("1.10.0.0")]

namespace MDev
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            // Must run BEFORE any method referencing WebView2 types is JIT-compiled
            StandaloneBootstrap.Initialize();

            try
            {
                if (Environment.OSVersion.Version.Major >= 6)
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                // Ignore DPI awareness setup failure
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string verifyOutFile = null;
            List<string> initialPaths = new List<string>();
            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    string arg = args[i];
                    if (string.Equals(arg, "--verify-standalone", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    {
                        verifyOutFile = args[i + 1];
                        i++;
                        continue;
                    }

                    if (!string.IsNullOrWhiteSpace(arg))
                    {
                        try
                        {
                            initialPaths.Add(Path.GetFullPath(arg));
                        }
                        catch
                        {
                            // Preserve raw arg so MainForm can report invalid/missing path (#17)
                            initialPaths.Add(arg);
                        }
                    }
                }
            }

            return RunApp(initialPaths.ToArray(), verifyOutFile);
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int RunApp(string[] initialPaths, string verifyOutFile)
        {
            MainForm form = new MainForm(initialPaths, verifyOutFile);
            Application.Run(form);
            return form.VerifyExitCode;
        }
    }
}
