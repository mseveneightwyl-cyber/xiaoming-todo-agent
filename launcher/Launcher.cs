using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class Launcher
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        string project = AppDomain.CurrentDomain.BaseDirectory;
        string projectIdentity = GetProjectIdentity(project);
        string instance = "Local\\Xiaoming-" + projectIdentity;

        bool firstInstance;
        using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, instance + "-open"))
        using (var mutex = new Mutex(true, instance, out firstInstance))
        {
            if (!firstInstance)
            {
                activate.Set();
                return;
            }

            using (var app = new StartupWindow(project, projectIdentity, activate))
                Application.Run(app);
        }
    }

    private static string GetProjectIdentity(string project)
    {
        string path = Path.GetFullPath(project);
        if (path.Length > Path.GetPathRoot(path).Length)
            path = path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

        char[] normalized = path.Replace('\\', '/').ToCharArray();
        for (int index = 0; index < normalized.Length; index++)
        {
            char letter = normalized[index];
            if (letter >= 'A' && letter <= 'Z') normalized[index] = (char)(letter + 'a' - 'A');
        }

        using (var sha = SHA256.Create())
        {
            byte[] bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(normalized));
            return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
        }
    }
}

internal sealed class StartupWindow : Form
{
    private readonly string project;
    private readonly string projectIdentity;
    private readonly EventWaitHandle activate;
    private readonly Label status;
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip menu;
    private RegisteredWaitHandle activation;
    private Process server;
    private string url;

    internal StartupWindow(string project, string projectIdentity, EventWaitHandle activate)
    {
        this.project = project;
        this.projectIdentity = projectIdentity;
        this.activate = activate;
        Text = "小明待办";
        Icon = SystemIcons.Application;
        ClientSize = new Size(400, 108);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        ControlBox = false;
        Font = new Font(SystemFonts.MessageBoxFont.FontFamily, 11);

        status = new Label { Text = "正在启动小明…", AutoSize = false, Location = new Point(20, 20), Size = new Size(360, 32) };
        var progress = new ProgressBar { Style = ProgressBarStyle.Marquee, Location = new Point(20, 66), Size = new Size(360, 10) };
        Controls.Add(status);
        Controls.Add(progress);

        menu = new ContextMenuStrip();
        menu.Items.Add("打开小明", null, (sender, args) => OpenBrowser());
        menu.Items.Add("退出启动器", null, (sender, args) => Close());
        tray = new NotifyIcon { Icon = Icon, Text = "小明待办", ContextMenuStrip = menu };
        tray.DoubleClick += (sender, args) => OpenBrowser();
        Shown += async (sender, args) => await StartAsync();
        FormClosed += (sender, args) => ShutDown();
    }

    private async Task StartAsync()
    {
        try
        {
            if (!File.Exists(Path.Combine(project, "server", "index.ts")))
                throw new InvalidOperationException("请把小明.exe 放回项目文件夹，再双击启动。");

            string node = await Task.Run(() => FindNode());
            string apiKey = null;
            if (!await Task.Run(() => HasConfiguredApiKey(node)))
            {
                string appData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (!Path.IsPathRooted(appData))
                    throw new InvalidOperationException("无法打开当前 Windows 账号的应用数据目录。");

                var store = new ApiKeyStore(Path.Combine(appData, "XiaomingTodo", "deepseek-key.bin"));
                apiKey = await Task.Run(() => store.Load());
                if (String.IsNullOrWhiteSpace(apiKey))
                {
                    status.Text = "正在等待密钥设置…";
                    using (var setup = new ApiKeyDialog(store))
                    {
                        if (setup.ShowDialog(this) != DialogResult.OK)
                        {
                            Close();
                            return;
                        }
                        apiKey = setup.ApiKey;
                    }
                }
            }

            var progress = new Progress<string>(text => status.Text = text);
            url = await Task.Run(() => StartApp(node, apiKey, progress));
            if (server != null)
            {
                menu.Items[1].Text = "退出并停止小明";
                server.EnableRaisingEvents = true;
                server.Exited += (sender, args) =>
                {
                    if (IsHandleCreated) BeginInvoke((Action)Close);
                };
            }

            tray.Visible = true;
            activation = ThreadPool.RegisterWaitForSingleObject(activate, (state, timedOut) =>
            {
                if (IsHandleCreated) BeginInvoke((Action)OpenBrowser);
            }, null, Timeout.Infinite, false);

            OpenBrowser();
            Hide();
        }
        catch (Exception error)
        {
            MessageBox.Show(this, error.Message, "小明启动失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            Close();
        }
    }

    private string StartApp(string node, string apiKey, IProgress<string> progress)
    {
        string npm = Path.Combine(Path.GetDirectoryName(node), "node_modules", "npm", "bin", "npm-cli.js");
        if (!File.Exists(npm))
            throw new InvalidOperationException("未找到 npm。请重新安装包含 npm 的 Node.js，再打开小明。");

        if (!File.Exists(Path.Combine(project, "node_modules", "esbuild", "package.json")) ||
            !File.Exists(Path.Combine(project, "node_modules", "express", "package.json")))
        {
            progress.Report("首次启动，正在安装所需组件…");
            RunNode(node, Quote(npm) + " ci --include=dev --no-audit --no-fund --fetch-retries=1 --fetch-timeout=30000", 240000,
                "安装所需组件失败。请检查网络连接，然后重新打开小明。");
        }

        progress.Report("正在准备聊天界面…");
        RunNode(node, Quote(npm) + " run build", 30000,
            "无法构建聊天界面。请确认程序文件完整，再重新打开小明。");

        int port;
        if (!Int32.TryParse(Environment.GetEnvironmentVariable("PORT"), out port) || port < 1 || port > 65535)
            port = 3000;
        string address = LocalAddress(port);
        if (IsXiaoming(address))
        {
            if (apiKey == null) return address;
            throw new InvalidOperationException("检测到已有的小明服务。密钥已保存，请先退出旧服务，再启动小明。");
        }
        if (!CanListen(port)) port = GetAvailablePort();
        address = LocalAddress(port);

        progress.Report("正在启动本地待办服务…");
        var run = NodeStart(node, "--use-env-proxy --env-file-if-exists=.env server/index.ts");
        run.EnvironmentVariables["PORT"] = port.ToString();
        if (apiKey != null) run.EnvironmentVariables["DEEPSEEK_API_KEY"] = apiKey;
        server = Process.Start(run);

        var timer = Stopwatch.StartNew();
        while (timer.ElapsedMilliseconds < 12000 && !server.HasExited)
        {
            if (IsXiaoming(address)) return address;
            Thread.Sleep(180);
        }

        throw new InvalidOperationException("本地服务未能启动。请关闭已打开的小明窗口，再双击重试。");
    }

    private static string FindNode()
    {
        string search = Environment.GetEnvironmentVariable("PATH") ?? String.Empty;
        string installed = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs");
        foreach (string entry in (search + ";" + installed).Split(';'))
        {
            string directory = entry.Trim().Trim('"');
            if (directory.Length == 0 || !Path.IsPathRooted(directory)) continue;
            string candidate = Path.Combine(directory, "node.exe");
            if (File.Exists(candidate) && IsSupportedNode(candidate)) return candidate;
        }

        throw new InvalidOperationException("运行小明需要 Node.js 24.12 或更高版本。请安装后再双击小明.exe。");
    }

    private static bool IsSupportedNode(string candidate)
    {
        var start = new ProcessStartInfo(candidate, "--version") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
        try
        {
            using (var process = Process.Start(start))
            {
                if (!process.WaitForExit(5000))
                {
                    process.Kill();
                    return false;
                }

                Version version;
                return process.ExitCode == 0 && Version.TryParse(process.StandardOutput.ReadToEnd().Trim().TrimStart('v'), out version)
                    && version >= new Version(24, 12, 0);
            }
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return false;
        }
    }

    private ProcessStartInfo NodeStart(string node, string arguments)
    {
        return new ProcessStartInfo(node, arguments)
        {
            WorkingDirectory = project,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };
    }

    private bool HasConfiguredApiKey(string node)
    {
        const string probe = "process.exit(process.env.DEEPSEEK_API_KEY?.trim() ? 0 : 1)";
        using (var process = Process.Start(NodeStart(node, "--env-file-if-exists=.env -e " + Quote(probe))))
        {
            if (!process.WaitForExit(5000))
            {
                process.Kill();
                throw new InvalidOperationException("检查 DeepSeek 配置超时，请重新启动小明。");
            }
            return process.ExitCode == 0;
        }
    }

    private void RunNode(string node, string arguments, int timeout, string failure)
    {
        using (var process = Process.Start(NodeStart(node, arguments)))
        {
            if (!process.WaitForExit(timeout))
            {
                process.Kill();
                throw new InvalidOperationException(failure);
            }
            if (process.ExitCode != 0) throw new InvalidOperationException(failure);
        }
    }

    private static string Quote(string value)
    {
        return "\"" + value + "\"";
    }

    private static string LocalAddress(int port)
    {
        return "http://127.0.0.1:" + port + "/";
    }

    private bool IsXiaoming(string address)
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(address);
            request.Proxy = null;
            request.AllowAutoRedirect = false;
            request.Timeout = 500;
            request.ReadWriteTimeout = 500;
            using (var response = (HttpWebResponse)request.GetResponse())
            {
                return response.StatusCode == HttpStatusCode.OK
                    && response.Headers["X-Xiaoming-Project"] == projectIdentity;
            }
        }
        catch (WebException) { return false; }
        catch (IOException) { return false; }
    }

    private static bool CanListen(int port)
    {
        try { return BindOnce(port) == port; }
        catch (SocketException) { return false; }
    }

    private static int GetAvailablePort()
    {
        return BindOnce(0);
    }

    private static int BindOnce(int port)
    {
        var listener = new TcpListener(IPAddress.Loopback, port);
        listener.ExclusiveAddressUse = true;
        try
        {
            listener.Start();
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        }
        finally { listener.Stop(); }
    }

    private void OpenBrowser()
    {
        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        catch (System.ComponentModel.Win32Exception)
        {
            MessageBox.Show(this, "请在浏览器打开 " + url, "小明待办", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
    }

    private void ShutDown()
    {
        if (activation != null) activation.Unregister(null);
        tray.Visible = false;
        tray.Dispose();
        menu.Dispose();
        if (server == null) return;
        try
        {
            if (!server.HasExited) server.Kill();
        }
        catch (InvalidOperationException) { }
        finally { server.Dispose(); }
    }
}
