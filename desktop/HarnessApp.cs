using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("Ju6ix Legion 1.0")]
[assembly: System.Reflection.AssemblyProduct("Ju6ix Legion 1.0")]
[assembly: System.Reflection.AssemblyDescription("Ju6ix Legion 1.0 desktop AI agent")]
[assembly: System.Reflection.AssemblyVersion("1.0.3.0")]
[assembly: System.Reflection.AssemblyFileVersion("1.0.3.0")]

namespace HarnessDesktop
{
    internal sealed class MainForm : Form
    {
        private const string AppUrl = "http://127.0.0.1:4317/";
        private readonly string projectRoot;
        private readonly string userDataFolder;
        private readonly Label statusLabel;
        private WebView2 webView;
        private Process serverProcess;
        private bool ownsServer;
        private bool closing;

        public MainForm()
        {
            projectRoot = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
            userDataFolder = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Ju6ix Legion 1.0",
                "WebView2"
            );

            Text = "Ju6ix Legion 1.0";
            AutoScaleMode = AutoScaleMode.None;
            Rectangle workArea = Screen.PrimaryScreen.WorkingArea;
            Width = Math.Min(1480, workArea.Width - 80);
            Height = Math.Min(960, workArea.Height - 80);
            MinimumSize = new Size(900, 600);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(18, 17, 15);
            try
            {
                string iconPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "icon.ico");
                if (!File.Exists(iconPath))
                {
                    iconPath = Path.Combine(projectRoot, "web", "ju6ix-legion-round.ico");
                }
                Icon = File.Exists(iconPath)
                    ? new System.Drawing.Icon(iconPath)
                    : System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch
            {
            }

            statusLabel = new Label();
            statusLabel.Text = "Starting Ju6ix Legion 1.0...";
            statusLabel.Dock = DockStyle.Fill;
            statusLabel.TextAlign = ContentAlignment.MiddleCenter;
            statusLabel.ForeColor = Color.FromArgb(180, 173, 161);
            statusLabel.BackColor = Color.FromArgb(18, 17, 15);
            statusLabel.Font = new Font("Segoe UI", 11f);
            Controls.Add(statusLabel);

            HandleCreated += OnHandleCreated;
            Shown += OnShown;
            FormClosing += OnFormClosing;
        }

        private void OnHandleCreated(object sender, EventArgs e)
        {
            int dark = 1;
            try
            {
                DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            }
            catch
            {
            }
            int rounded = 2;
            try
            {
                DwmSetWindowAttribute(Handle, 33, ref rounded, sizeof(int));
            }
            catch
            {
            }
            if (Icon != null)
            {
                try
                {
                    SendMessage(Handle, 0x80, new IntPtr(1), Icon.Handle);
                    SendMessage(Handle, 0x80, new IntPtr(0), Icon.Handle);
                }
                catch
                {
                }
            }
        }

        private async void OnShown(object sender, EventArgs e)
        {
            try
            {
                bool ready = await EnsureServerAsync();
                if (!ready)
                {
                    ShowStatus(
                        "Ju6ix Legion 1.0 could not start its local engine.\nRun \"harness web\" in a terminal to see the error.",
                        true
                    );
                    return;
                }
                await CreateWebViewAsync();
            }
            catch (Exception error)
            {
                ShowStatus("Ju6ix Legion 1.0 failed to start.\n" + error.Message, true);
            }
        }

        private void ShowStatus(string text, bool error)
        {
            statusLabel.Visible = true;
            statusLabel.Text = text;
            statusLabel.ForeColor = error
                ? Color.FromArgb(225, 124, 112)
                : Color.FromArgb(180, 173, 161);
        }

        private async Task<bool> EnsureServerAsync()
        {
            if (PingServer())
            {
                return true;
            }

            string cli = ResolveCliPath();
            if (!File.Exists(cli))
            {
                ShowStatus("Missing local app files.\nExpected: " + cli, true);
                return false;
            }

            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = FindNode();
            info.Arguments = "\"" + cli + "\" web --no-open";
            info.WorkingDirectory = ResolveWorkspace();
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.WindowStyle = ProcessWindowStyle.Hidden;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;

            serverProcess = Process.Start(info);
            if (serverProcess == null)
            {
                return false;
            }
            serverProcess.EnableRaisingEvents = true;
            serverProcess.OutputDataReceived += delegate { };
            serverProcess.ErrorDataReceived += delegate { };
            serverProcess.BeginOutputReadLine();
            serverProcess.BeginErrorReadLine();

            for (int attempt = 0; attempt < 80; attempt++)
            {
                await Task.Delay(250);
                if (PingServer())
                {
                    ownsServer = !serverProcess.HasExited;
                    if (ownsServer)
                    {
                        serverProcess.Exited += OnServerExited;
                    }
                    return true;
                }
                if (serverProcess.HasExited)
                {
                    break;
                }
            }
            return false;
        }

        private void OnServerExited(object sender, EventArgs e)
        {
            if (closing)
            {
                return;
            }
            try
            {
                BeginInvoke(new Action(delegate { Close(); }));
            }
            catch
            {
            }
        }

        private async Task CreateWebViewAsync()
        {
            statusLabel.Text = "Loading interface...";

            CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(
                null,
                userDataFolder,
                null
            );
            webView = new WebView2();
            webView.Dock = DockStyle.Fill;
            webView.Visible = false;
            Controls.Add(webView);

            await webView.EnsureCoreWebView2Async(environment);
            CoreWebView2 core = webView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = true;
            core.NewWindowRequested += OnNewWindowRequested;
            core.DocumentTitleChanged += OnDocumentTitleChanged;
            core.NavigationCompleted += OnNavigationCompleted;

            webView.Source = new Uri(AppUrl);
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (!e.IsSuccess)
            {
                ShowStatus("Could not load the Ju6ix Legion 1.0 interface.\n" + e.WebErrorStatus, true);
                return;
            }
            webView.Visible = true;
            webView.BringToFront();
            statusLabel.Visible = false;
        }

        private void OnDocumentTitleChanged(object sender, object e)
        {
            string title = webView.CoreWebView2.DocumentTitle;
            if (string.IsNullOrWhiteSpace(title))
            {
                title = "Ju6ix Legion 1.0";
            }
            Text = title;
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            string uri = e.Uri;
            bool external =
                uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                || uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
            if (!external)
            {
                return;
            }
            try
            {
                ProcessStartInfo info = new ProcessStartInfo(uri);
                info.UseShellExecute = true;
                Process.Start(info);
            }
            catch
            {
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            closing = true;
            if (ownsServer && serverProcess != null && !serverProcess.HasExited)
            {
                try
                {
                    serverProcess.Kill();
                }
                catch
                {
                }
                try
                {
                    serverProcess.WaitForExit(3000);
                }
                catch
                {
                }
            }
        }

        private static bool PingServer()
        {
            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(AppUrl + "api/ping");
                request.Timeout = 700;
                request.ReadWriteTimeout = 700;
                request.Proxy = null;
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream()))
                {
                    string body = reader.ReadToEnd();
                    return body.IndexOf("\"app\":\"harness\"", StringComparison.Ordinal) >= 0;
                }
            }
            catch
            {
                return false;
            }
        }

        private static string ResolveWorkspace()
        {
            string fallback = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            try
            {
                string workspaceFile = Path.Combine(
                    fallback,
                    ".ju6ix-legion",
                    "workspace.txt"
                );
                if (File.Exists(workspaceFile))
                {
                    string workspace = File.ReadAllText(workspaceFile).Trim();
                    if (workspace.Length > 0 && Directory.Exists(workspace))
                    {
                        return workspace;
                    }
                }
            }
            catch
            {
            }
            return fallback;
        }

        private string ResolveCliPath()
        {
            string installed = Path.Combine(
                AppDomain.CurrentDomain.BaseDirectory,
                "app",
                "dist",
                "src",
                "cli.js"
            );
            if (File.Exists(installed))
            {
                return installed;
            }
            return Path.Combine(projectRoot, "dist", "src", "cli.js");
        }

        private static string FindNode()
        {
            string bundled = Path.Combine(
                AppDomain.CurrentDomain.BaseDirectory,
                "runtime",
                "node.exe"
            );
            if (File.Exists(bundled))
            {
                return bundled;
            }

            string candidate = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                "nodejs",
                "node.exe"
            );
            if (File.Exists(candidate))
            {
                return candidate;
            }
            candidate = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                "nodejs",
                "node.exe"
            );
            if (File.Exists(candidate))
            {
                return candidate;
            }
            return "node.exe";
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(
            IntPtr hwnd,
            int attribute,
            ref int value,
            int size
        );

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam);
    }

    internal static class Program
    {
        private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr extraData);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindow(string className, string windowName);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr extraData);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int maxCount);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hwnd, int command);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

        [STAThread]
        private static void Main()
        {
            try
            {
                SetProcessDpiAwarenessContext(new IntPtr(-4));
            }
            catch
            {
                try
                {
                    SetProcessDPIAware();
                }
                catch
                {
                }
            }

            try
            {
                SetCurrentProcessExplicitAppUserModelID("Ju6ix.Legion.1.0");
            }
            catch
            {
            }

            bool created;
            using (Mutex mutex = new Mutex(true, "Ju6ixLegion1Desktop", out created))
            {
                if (!created)
                {
                    IntPtr existing = FindWindow(null, "Ju6ix Legion 1.0");
                    if (existing == IntPtr.Zero)
                    {
                        EnumWindows(
                            delegate(IntPtr hwnd, IntPtr extraData)
                            {
                                if (!IsWindowVisible(hwnd))
                                {
                                    return true;
                                }
                                StringBuilder title = new StringBuilder(512);
                                GetWindowText(hwnd, title, title.Capacity);
                                string value = title.ToString();
                                if (
                                    value == "Ju6ix Legion 1.0"
                                    || value.EndsWith("Ju6ix Legion 1.0", StringComparison.Ordinal)
                                )
                                {
                                    existing = hwnd;
                                    return false;
                                }
                                return true;
                            },
                            IntPtr.Zero
                        );
                    }
                    if (existing != IntPtr.Zero)
                    {
                        ShowWindow(existing, 9);
                        SetForegroundWindow(existing);
                    }
                    else
                    {
                        MessageBox.Show(
                            "Ju6ix Legion 1.0 is already open.",
                            "Ju6ix Legion 1.0",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information
                        );
                    }
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm());
                GC.KeepAlive(mutex);
            }
        }
    }
}
