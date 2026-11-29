using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace ZhihangLauncher
{
    internal static class Program
    {
        [STAThread] static int Main(string[] args)
        {
            // A WinExe may have redirected stderr but no console handle.
            // Setting Console.OutputEncoding calls SetConsoleOutputCP and fails in that case.
            Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });
            bool stop = false, noOpenBrowser = false;
            foreach (string arg in args)
            {
                if (arg == "--stop") stop = true;
                else if (arg == "--no-open-browser") noOpenBrowser = true;
                else { Console.Error.WriteLine("支持的参数：--stop、--no-open-browser"); return 2; }
            }
            string root = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
            string script = Path.Combine(root, "scripts", stop ? "stop.ps1" : "start.ps1");
            string message = stop
                ? "未能停止职航。请确认服务属于此安装目录；也可运行目录中的“停止职航.cmd”查看原因。"
                : "未能启动职航。请先完整解压或安装到可写目录，检查端口是否被另一份职航占用；也可运行“启动职航.cmd”查看原因。";
            try
            {
                if (!File.Exists(script) || !File.Exists(Path.Combine(root, "runtime", "node.exe"))
                    || !File.Exists(Path.Combine(root, "dist", "index.html")))
                    throw new InvalidOperationException("运行文件不完整，请重新解压或安装整个运行包。");
                string powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe");
                ProcessStartInfo info = new ProcessStartInfo(powershell,
                    "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\"" + (!stop && noOpenBrowser ? " -NoOpenBrowser" : ""))
                {
                    WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden, RedirectStandardOutput = true, RedirectStandardError = true
                };
                using (Process process = new Process { StartInfo = info })
                {
                    // Drain bounded script output, but never reproduce configuration or logs in a dialog.
                    process.OutputDataReceived += delegate { };
                    process.ErrorDataReceived += delegate { };
                    process.Start(); process.BeginOutputReadLine(); process.BeginErrorReadLine();
                    if (!process.WaitForExit(60000))
                    {
                        try { process.Kill(); } catch { }
                        message = "启动或停止操作超时。请先运行“停止职航.cmd”核对当前服务，再重试；个人资料会保留。";
                        throw new TimeoutException();
                    }
                    if (process.ExitCode != 0) throw new InvalidOperationException();
                    // No second parameterless WaitForExit: a background service may retain pipe handles.
                    return 0;
                }
            }
            catch
            {
                Console.Error.WriteLine(message);
                if (!noOpenBrowser) MessageBox.Show(message, "职航", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return 1;
            }
        }
    }
}
