using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

/// <summary>
/// MQDH desktop launcher: installs the bundled offline runtime on first start,
/// serves the inherited DSH Web UI on loopback, and opens it in an app window.
/// Runs without a console window; <c>--stop</c> terminates the background server.
/// </summary>
internal static class MqdhLauncher
{
    private const string Title = "MQDH";
    private const int WaitForServerMs = 120000;
    private static readonly Regex WebUrl = new Regex(@"http://127\.0\.0\.1:(\d+)/\?token=([A-Za-z0-9_\-]+)", RegexOptions.Compiled);
    private static string openedUrl = null;

    private static string Root
    {
        get { return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/'); }
    }

    private static string HomeDir
    {
        get
        {
            string configured = Environment.GetEnvironmentVariable("MQDH_HOME");
            if (!string.IsNullOrEmpty(configured)) return configured;
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "MQDH", "data");
        }
    }

    private static string PidFile { get { return Path.Combine(HomeDir, "launcher.pid"); } }
    private static string UrlFile { get { return Path.Combine(HomeDir, "workbench.url"); } }
    private static string LogFile { get { return Path.Combine(HomeDir, "launcher.log"); } }

    [STAThread]
    private static void Main(string[] args)
    {
        try
        {
            if (args.Length > 0 && args[0] == "--stop")
            {
                Stop();
                return;
            }
            Start();
        }
        catch (Exception error)
        {
            try
            {
                Directory.CreateDirectory(HomeDir);
                Log(DateTime.Now.ToString("o") + " launcher failed: " + error);
                MessageBox.Show(
                    "MQDH failed to start." + Environment.NewLine + Environment.NewLine + error.Message +
                    Environment.NewLine + Environment.NewLine + "Log: " + LogFile,
                    Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            catch
            {
                // No window can be shown if even the log cannot be written.
            }
        }
    }

    private static bool Running(out int pid)
    {
        pid = 0;
        try
        {
            if (!File.Exists(PidFile)) return false;
            string text = File.ReadAllText(PidFile).Trim();
            if (!int.TryParse(text, out pid)) return false;
            Process process = Process.GetProcessById(pid);
            return process != null && !process.HasExited;
        }
        catch
        {
            return false;
        }
    }

    private static void Start()
    {
        Directory.CreateDirectory(HomeDir);
        int existing;
        if (Running(out existing))
        {
            OpenWorkbench(ReadSavedUrl());
            return;
        }

        string node = Path.Combine(Root, "runtime", "node.exe");
        string script = Path.Combine(Root, "scripts", "mqdh.mjs");
        if (!File.Exists(node)) throw new FileNotFoundException("bundled Node runtime is missing", node);
        if (!File.Exists(script)) throw new FileNotFoundException("MQDH launcher script is missing", script);

        string runtimeDeps = Path.Combine(Root, "runtime-deps");
        if (Directory.Exists(runtimeDeps) && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("MQDH_BOOTSTRAP_OFFLINE")))
        {
            Environment.SetEnvironmentVariable("MQDH_BOOTSTRAP_OFFLINE", runtimeDeps);
        }
        Environment.SetEnvironmentVariable("MQDH_HOME", HomeDir);
        if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("MQDH_WORKSPACE")))
        {
            Environment.SetEnvironmentVariable("MQDH_WORKSPACE", Path.Combine(HomeDir, "workspace"));
        }

        Bootstrap(node, script);
        StartServer(node, script);
    }

    private static void StartServer(string node, string script)
    {
        ProcessStartInfo start = new ProcessStartInfo();
        start.FileName = node;
        start.Arguments = "\"" + script + "\" --no-open --port 0";
        start.WorkingDirectory = Root;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.WindowStyle = ProcessWindowStyle.Hidden;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;

        Process child = Process.Start(start);
        if (child == null) throw new InvalidOperationException("could not start the bundled runtime");
        File.WriteAllText(PidFile, child.Id.ToString());

        child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs data)
        {
            Log(data.Data);
            TryCaptured(data.Data);
        };
        child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs data) { Log(data.Data); };
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();

        DateTime deadline = DateTime.UtcNow.AddMilliseconds(WaitForServerMs);
        while (openedUrl == null && DateTime.UtcNow < deadline)
        {
            if (child.HasExited) throw new InvalidOperationException("MQDH exited before the workbench was ready (exit code " + child.ExitCode + "). Log: " + LogFile);
            Thread.Sleep(150);
        }
        if (openedUrl == null) throw new TimeoutException("timed out waiting for the MQDH workbench. Log: " + LogFile);
    }

    private static void TryCaptured(string line)
    {
        if (openedUrl != null || line == null) return;
        Match match = WebUrl.Match(line);
        if (!match.Success) return;
        openedUrl = "http://127.0.0.1:" + match.Groups[1].Value + "/mqdh";
        try { File.WriteAllText(UrlFile, openedUrl); } catch { }
        OpenWorkbench(openedUrl);
    }

    private static string ReadSavedUrl()
    {
        try
        {
            if (File.Exists(UrlFile))
            {
                string url = File.ReadAllText(UrlFile).Trim();
                if (url.StartsWith("http://127.0.0.1:")) return url;
            }
        }
        catch
        {
            // A missing or stale URL falls through to a server restart.
        }
        return null;
    }

    private static void OpenWorkbench(string url)
    {
        if (string.IsNullOrEmpty(url))
        {
            throw new InvalidOperationException("the MQDH workbench URL is unavailable; run MQDH.exe --stop and retry");
        }
        string edge = FindEdge();
        if (edge != null)
        {
            ProcessStartInfo edgeStart = new ProcessStartInfo();
            edgeStart.FileName = edge;
            edgeStart.Arguments = "--app=" + url + " --window-size=1280,860";
            edgeStart.UseShellExecute = false;
            edgeStart.CreateNoWindow = true;
            Process.Start(edgeStart);
            return;
        }
        Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
    }

    private static string FindEdge()
    {
        string[] bases = new string[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
        };
        foreach (string baseDir in bases)
        {
            string candidate = Path.Combine(baseDir, "Microsoft", "Edge", "Application", "msedge.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static void Bootstrap(string node, string script)
    {
        ProcessStartInfo start = new ProcessStartInfo();
        start.FileName = node;
        start.Arguments = "\"" + script + "\" bootstrap --json";
        start.WorkingDirectory = Root;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.WindowStyle = ProcessWindowStyle.Hidden;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;

        Process child = Process.Start(start);
        if (child == null) throw new InvalidOperationException("could not start the MQDH runtime installer");
        string output = child.StandardOutput.ReadToEnd();
        string error = child.StandardError.ReadToEnd();
        if (!child.WaitForExit(300000))
        {
            try { child.Kill(); } catch { }
            throw new TimeoutException("timed out installing the MQDH runtime");
        }
        Log(DateTime.Now.ToString("o") + " bootstrap exit=" + child.ExitCode);
        if (!string.IsNullOrEmpty(output)) Log(output);
        if (!string.IsNullOrEmpty(error)) Log(error);
        if (child.ExitCode != 0)
        {
            throw new InvalidOperationException("the MQDH runtime installer failed with exit code " + child.ExitCode + ". Log: " + LogFile);
        }
    }

    private static void Log(string line)
    {
        if (string.IsNullOrEmpty(line)) return;
        try { File.AppendAllText(LogFile, line + Environment.NewLine); } catch { }
    }

    private static void Stop()
    {
        int pid;
        if (!Running(out pid))
        {
            MessageBox.Show("MQDH is not running.", Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        try
        {
            ProcessStartInfo kill = new ProcessStartInfo();
            kill.FileName = "taskkill.exe";
            kill.Arguments = "/PID " + pid + " /T /F";
            kill.UseShellExecute = false;
            kill.CreateNoWindow = true;
            Process.Start(kill);
        }
        finally
        {
            try { File.Delete(PidFile); } catch { }
            try { File.Delete(UrlFile); } catch { }
        }
        MessageBox.Show("MQDH stopped.", Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
    }
}
