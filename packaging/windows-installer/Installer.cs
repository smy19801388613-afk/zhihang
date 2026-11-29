using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace ZhihangInstaller
{
    public sealed class PayloadFile { public string path; public long size; public string sha256; }
    public sealed class PayloadManifest
    {
        public int schema; public string application; public string version; public string platform;
        public string root; public string zipSha256; public long expandedBytes; public PayloadFile[] files;
    }
    internal static class Installer
    {
        internal static Stream Resource(string name)
        {
            Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
            if (stream == null) throw new InvalidDataException("安装资源缺失，请重新获取安装包。");
            return stream;
        }
        internal static Icon BrandIcon()
        {
            // Let the Windows shell decode PNG-backed ICO frames for .NET Framework.
            return Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
        }
        internal static string Hash(Stream stream)
        {
            using (SHA256 sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }
        internal static string ReadEntry(ZipArchive archive, string path)
        {
            ZipArchiveEntry entry = archive.GetEntry(path);
            if (entry == null || entry.Length > 1024 * 1024) throw new InvalidDataException("发行信息或许可文件无效。");
            using (StreamReader reader = new StreamReader(entry.Open(), Encoding.UTF8, true)) return reader.ReadToEnd();
        }
        internal static PayloadManifest Manifest()
        {
            using (Stream stream = Resource("Zhihang.Manifest.json"))
            {
                if (Hash(stream) != BuildInfo.ManifestSha256) throw new InvalidDataException("安装清单校验失败。");
                stream.Position = 0;
                using (StreamReader reader = new StreamReader(stream, Encoding.UTF8, true))
                {
                    JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
                    PayloadManifest manifest = json.Deserialize<PayloadManifest>(reader.ReadToEnd());
                    if (manifest == null || manifest.schema != 1 || manifest.application != "zhihang" || manifest.version != BuildInfo.Version
                        || manifest.platform != "win32-x64" || manifest.zipSha256 != BuildInfo.PayloadSha256
                        || manifest.root != "zhihang-" + BuildInfo.Version + "-windows-x64" || manifest.files == null
                        || manifest.files.Length < 10 || manifest.files.Length > 20000 || manifest.expandedBytes > 1024L * 1024 * 1024)
                        throw new InvalidDataException("安装清单版本或大小不符合要求。");
                    return manifest;
                }
            }
        }
        internal static void CheckExistingAncestors(string path)
        {
            string current = Path.GetFullPath(path);
            while (!String.IsNullOrEmpty(current))
            {
                if (File.Exists(current) && !Directory.Exists(current)) throw new IOException("安装路径经过已有文件。");
                if (Directory.Exists(current) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("为避免覆盖其他位置，安装路径不能经过链接或目录联接。");
                DirectoryInfo parent = Directory.GetParent(current);
                current = parent == null ? null : parent.FullName;
            }
        }
        internal static string TargetPath(string requested)
        {
            if (String.IsNullOrWhiteSpace(requested) || !Regex.IsMatch(requested, @"^[A-Za-z]:[\\/]"))
                throw new IOException("请选择本机磁盘上的绝对安装路径，例如 C:\\Users\\你的账户\\AppData\\Local\\Programs\\Zhihang。");
            if (requested.Substring(2).Contains(":")) throw new IOException("不支持该安装路径。");
            foreach (string part in requested.Substring(3).Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries))
                if (part == "." || part == ".." || part.EndsWith(".") || part.EndsWith(" ") || Reserved(part)) throw new IOException("安装路径包含不支持的名称。");
            string path = Path.GetFullPath(requested).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (path.Length < 4 || path.Length > 150) throw new IOException("安装路径不能是磁盘根目录，且长度应不超过 150 字符。");
            CheckExistingAncestors(path);
            if (File.Exists(path) || Directory.Exists(path) && Directory.EnumerateFileSystemEntries(path).Any())
                throw new IOException("目标目录不是空目录，安装已停止。请选一个新目录；不会覆盖已有程序或个人资料。");
            return path;
        }
        internal static bool Reserved(string value)
        {
            return Regex.IsMatch(value, @"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", RegexOptions.IgnoreCase);
        }
        internal static string RelativePath(string value)
        {
            if (String.IsNullOrEmpty(value) || value.StartsWith("/") || value.Contains("\\") || value.Contains(":")) throw new InvalidDataException("安装包包含不安全路径。");
            string[] parts = value.Split('/');
            foreach (string part in parts)
                if (String.IsNullOrEmpty(part) || part == "." || part == ".." || part.EndsWith(".") || part.EndsWith(" ")
                    || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || Reserved(part)) throw new InvalidDataException("安装包包含无效文件名称。");
            return String.Join(Path.DirectorySeparatorChar.ToString(), parts);
        }
        internal static string Within(string root, string relative)
        {
            string full = Path.GetFullPath(Path.Combine(root, relative));
            if (!full.StartsWith(root.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase) || full.Length >= 248)
                throw new IOException("安装路径过长或超出目标目录，请选择更短的安装位置。");
            return full;
        }
        internal static string Install(string requested, Action<int, string> progress)
        {
            if (!Environment.Is64BitOperatingSystem) throw new PlatformNotSupportedException("此安装器仅支持 Windows x64。");
            string target = TargetPath(requested);
            PayloadManifest manifest = Manifest();
            progress(1, "正在核验内置运行包……");
            using (Stream stream = Resource("Zhihang.Payload.zip"))
            {
                if (Hash(stream) != BuildInfo.PayloadSha256) throw new InvalidDataException("运行包 SHA-256 校验失败，请重新下载安装器。");
                stream.Position = 0;
                using (ZipArchive zip = new ZipArchive(stream, ZipArchiveMode.Read, true))
                {
                    Dictionary<string, PayloadFile> expected = new Dictionary<string, PayloadFile>(StringComparer.OrdinalIgnoreCase);
                    foreach (PayloadFile file in manifest.files)
                    {
                        RelativePath(file.path);
                        if (file.size < 0 || file.size > 300L * 1024 * 1024 || !Regex.IsMatch(file.sha256 ?? "", "^[a-f0-9]{64}$") || expected.ContainsKey(file.path))
                            throw new InvalidDataException("安装清单存在无效或重复文件。");
                        expected.Add(file.path, file);
                    }
                    Dictionary<string, ZipArchiveEntry> entries = new Dictionary<string, ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
                    long expanded = 0;
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        if (!entry.FullName.StartsWith(manifest.root + "/", StringComparison.Ordinal)) throw new InvalidDataException("运行包必须只有一个已知根目录。");
                        string relative = entry.FullName.Substring(manifest.root.Length + 1);
                        if (String.IsNullOrEmpty(relative)) { if (entry.Name.Length == 0) continue; throw new InvalidDataException("无效根目录。"); }
                        if (entry.Name.Length == 0) { RelativePath(relative.TrimEnd('/')); continue; }
                        RelativePath(relative);
                        int mode = (entry.ExternalAttributes >> 16) & 0xF000;
                        if (mode != 0 && mode != 0x8000 || (entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0) throw new InvalidDataException("安装包不允许链接或特殊文件。");
                        PayloadFile file;
                        if (entries.ContainsKey(relative) || !expected.TryGetValue(relative, out file) || entry.Length != file.size) throw new InvalidDataException("运行包与文件清单不匹配。");
                        Within(target, RelativePath(relative));
                        entries.Add(relative, entry); expanded = checked(expanded + file.size);
                    }
                    if (entries.Count != expected.Count || expanded != manifest.expandedBytes) throw new InvalidDataException("运行包文件数或展开大小不匹配。");
                    JavaScriptSerializer json = new JavaScriptSerializer();
                    var release = json.Deserialize<Dictionary<string, object>>(ReadEntry(zip, manifest.root + "/RELEASE.json"));
                    var package = json.Deserialize<Dictionary<string, object>>(ReadEntry(zip, manifest.root + "/package.json"));
                    if ((string)release["application"] != "zhihang" || (string)release["version"] != BuildInfo.Version || (string)package["version"] != BuildInfo.Version
                        || (string)release["platform"] != "win32-x64" || (bool)release["includesUserData"] || !(bool)release["bundledRuntime"])
                        throw new InvalidDataException("运行包不是匹配版本的空白 Windows 发行包。");
                    foreach (string required in new[] { "runtime/node.exe", "runtime/LICENSE", "node_modules/tsx/dist/loader.mjs", "server/index.ts", "dist/index.html", "职航.exe", "assets/branding/zhihang.ico", "启动职航.cmd", "停止职航.cmd", "使用说明.txt", "THIRD_PARTY_NOTICES.txt" })
                        if (!entries.ContainsKey(required)) throw new InvalidDataException("运行包缺少必要文件。");
                    foreach (string relative in entries.Keys)
                        if (Regex.IsMatch(relative, @"^(data|test-results|\.git|\.codex|\.venv-jobspy)/|^\.env(?:$|\.)", RegexOptions.IgnoreCase)) throw new InvalidDataException("运行包含不应分发的本机数据。");
                    string parent = Path.GetDirectoryName(target);
                    Directory.CreateDirectory(parent); CheckExistingAncestors(parent);
                    string stage = Path.Combine(parent, ".zhihang-install-" + Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(stage);
                    try
                    {
                        int completed = 0;
                        foreach (var pair in entries)
                        {
                            string destination = Within(stage, RelativePath(pair.Key));
                            Directory.CreateDirectory(Path.GetDirectoryName(destination)); CheckExistingAncestors(Path.GetDirectoryName(destination));
                            using (Stream input = pair.Value.Open())
                            using (FileStream output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None)) input.CopyTo(output);
                            using (FileStream input = File.OpenRead(destination))
                                if (Hash(input) != expected[pair.Key].sha256) throw new InvalidDataException("安装文件校验失败：" + pair.Key);
                            completed++;
                            if (completed % 25 == 0 || completed == entries.Count) progress(5 + completed * 94 / entries.Count, "正在安装并逐文件校验 " + completed + " / " + entries.Count);
                        }
                        TargetPath(target); // Check again after all I/O, immediately before commit.
                        if (Directory.Exists(target)) Directory.Delete(target, false); // Empty only; never recursively remove a user folder.
                        Directory.Move(stage, target);
                        progress(100, "安装完成，文件校验通过。");
                        return target;
                    }
                    catch (Exception error)
                    {
                        // A failed install keeps its uniquely named staging directory; never recursively delete paths a user may have populated.
                        throw new IOException(error.Message + "\r\n尚未完成的文件仅保留在：" + stage + "\r\n目标已有资料没有被覆盖。", error);
                    }
                }
            }
        }
        internal static void Shortcuts(string target, string shortcutDirectory = null)
        {
            Type type = Type.GetTypeFromProgID("WScript.Shell", true);
            object shell = Activator.CreateInstance(type);
            try
            {
                string desktop = shortcutDirectory ?? Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                foreach (string action in new[] { "启动", "停止" })
                {
                    string name = action + "职航 " + BuildInfo.Version, destination = Path.Combine(desktop, name + ".lnk");
                    for (int number = 2; File.Exists(destination); number++) destination = Path.Combine(desktop, name + " (" + number + ").lnk");
                    object shortcut = type.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { destination });
                    try
                    {
                        Type shortcutType = shortcut.GetType();
                        bool hasLauncher = File.Exists(Path.Combine(target, "职航.exe"));
                        shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { Path.Combine(target, hasLauncher ? "职航.exe" : action + "职航.cmd") });
                        shortcutType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { hasLauncher && action == "停止" ? "--stop" : "" });
                        shortcutType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { Path.Combine(target, "assets", "branding", "zhihang.ico") + ",0" });
                        shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { target });
                        shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "职航本机求职助手" });
                        shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
                    }
                    finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shortcut); }
                }
            }
            finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell); }
        }
        internal static void Launch(string target)
        {
            string executable = Path.Combine(target, "职航.exe");
            if (File.Exists(executable))
            {
                Process.Start(new ProcessStartInfo(executable) { WorkingDirectory = target, UseShellExecute = false, CreateNoWindow = true });
                return;
            }
            Process.Start(new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(target, "scripts", "start.ps1") + "\"")
            { WorkingDirectory = target, UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden });
        }
    }
    internal sealed class SetupForm : Form
    {
        readonly TextBox destination = new TextBox(); readonly Button browse = new Button(); readonly Button install = new Button();
        readonly CheckBox shortcut = new CheckBox(); readonly CheckBox launch = new CheckBox(); readonly ProgressBar progress = new ProgressBar();
        readonly Label status = new Label(); bool busy;
        internal SetupForm()
        {
            Text = "职航 " + BuildInfo.Version + " · Windows 安装"; ClientSize = new Size(660, 430);
            StartPosition = FormStartPosition.CenterScreen; FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false;
            Font = new Font("Microsoft YaHei UI", 9F); AutoScaleMode = AutoScaleMode.Dpi;
            Icon = Installer.BrandIcon();
            using (Stream stream = Installer.Resource("Zhihang.Logo.png"))
            using (Image logo = Image.FromStream(stream)) Controls.Add(new PictureBox { Image = new Bitmap(logo), Location = new Point(30, 23), Size = new Size(48, 48), SizeMode = PictureBoxSizeMode.Zoom });
            Controls.Add(new Label { Text = "安装职航 " + BuildInfo.Version, Font = new Font(Font.FontFamily, 19F, FontStyle.Bold), Location = new Point(91, 25), Size = new Size(530, 40) });
            Controls.Add(new Label { Text = "本地求职与简历助手 · Windows x64\r\n内含 Node.js 和运行依赖；安装不联网、不需要管理员权限。", Location = new Point(30, 78), Size = new Size(590, 49) });
            Controls.Add(new Label { Text = "安装到新目录或空目录（不会覆盖已有个人资料）：", Location = new Point(30, 139), Size = new Size(580, 25) });
            destination.SetBounds(30, 169, 500, 28); destination.Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Zhihang"); Controls.Add(destination);
            browse.Text = "浏览…"; browse.SetBounds(544, 167, 83, 31); browse.Click += delegate { using (var dialog = new FolderBrowserDialog { Description = "选择安装位置。目标必须为新目录或空目录。", ShowNewFolderButton = true }) if (dialog.ShowDialog(this) == DialogResult.OK) destination.Text = dialog.SelectedPath; }; Controls.Add(browse);
            shortcut.Text = "创建当前用户的桌面启动 / 停止快捷方式"; shortcut.SetBounds(30, 213, 585, 27); shortcut.Checked = false; Controls.Add(shortcut);
            launch.Text = "安装完成后启动职航并打开本机页面"; launch.SetBounds(30, 244, 585, 27); launch.Checked = false; Controls.Add(launch);
            Controls.Add(new Label { Text = "资料保存于安装目录的 data 文件夹。移动或移除前请先停止并备份资料。", Location = new Point(30, 281), Size = new Size(590, 28) });
            progress.SetBounds(30, 318, 597, 18); Controls.Add(progress); status.SetBounds(30, 345, 597, 26); status.Text = "准备就绪。默认仅安装，不启动、不创建快捷方式。"; Controls.Add(status);
            Button license = new Button { Text = "组件许可", Location = new Point(30, 383), Size = new Size(112, 31) }; license.Click += delegate { try { using (Stream stream = Installer.Resource("Zhihang.Payload.zip")) using (var zip = new ZipArchive(stream, ZipArchiveMode.Read)) using (Form view = new Form { Text = "开源组件许可（完整文件随程序保留）", Width = 760, Height = 600, StartPosition = FormStartPosition.CenterParent }) { view.Controls.Add(new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill, Text = Installer.ReadEntry(zip, "zhihang-" + BuildInfo.Version + "-windows-x64/THIRD_PARTY_NOTICES.txt") + "\r\n\r\n--- Node.js ---\r\n" + Installer.ReadEntry(zip, "zhihang-" + BuildInfo.Version + "-windows-x64/runtime/LICENSE") }); view.ShowDialog(this); } } catch (Exception error) { MessageBox.Show(this, error.Message, "无法打开许可", MessageBoxButtons.OK, MessageBoxIcon.Warning); } }; Controls.Add(license);
            install.Text = "安装"; install.SetBounds(512, 383, 115, 31); install.Click += InstallClick; Controls.Add(install);
            FormClosing += delegate(object sender, FormClosingEventArgs e) { if (busy) { e.Cancel = true; MessageBox.Show(this, "正在校验并安装，请等待当前操作结束。", "安装中"); } };
        }
        async void InstallClick(object sender, EventArgs args)
        {
            if (busy) return;
            string path = destination.Text; bool createShortcut = shortcut.Checked, launchAfter = launch.Checked;
            busy = true; install.Enabled = browse.Enabled = destination.Enabled = shortcut.Enabled = launch.Enabled = false;
            try
            {
                string target = await Task.Run(() => Installer.Install(path, (value, message) => BeginInvoke(new Action(() => { progress.Value = value; status.Text = message; }))));
                List<string> warnings = new List<string>();
                if (createShortcut) try { Installer.Shortcuts(target); } catch { warnings.Add("桌面快捷方式未完成，可在安装目录手动运行启动/停止文件。"); }
                if (launchAfter) try { Installer.Launch(target); } catch { warnings.Add("未能启动，可在安装目录运行“职航.exe”。"); }
                MessageBox.Show(this, "安装完成：\r\n" + target + "\r\n\r\n" + (launchAfter ? "已按选择请求启动，请等待本机页面打开。" : "双击“职航.exe”即可打开本机职航。") + (warnings.Count > 0 ? "\r\n\r\n" + String.Join("\r\n", warnings) : ""), "安装完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
                busy = false; Close();
            }
            catch (Exception error) { MessageBox.Show(this, error.Message, "安装未完成", MessageBoxButtons.OK, MessageBoxIcon.Error); status.Text = "安装未完成；原目标资料未覆盖，请核对目录后重试。"; }
            finally { busy = false; install.Enabled = browse.Enabled = destination.Enabled = shortcut.Enabled = launch.Enabled = true; }
        }
    }
    internal static class Program
    {
        [STAThread] static int Main(string[] args)
        {
            if (args.Length != 0)
            {
                if (args.Length == 2 && args[0] == "--render-preview")
                {
                    try
                    {
                        if (!Path.IsPathRooted(args[1]) || File.Exists(args[1]) || !args[1].EndsWith(".png", StringComparison.OrdinalIgnoreCase)) throw new IOException("Preview needs a new absolute PNG path.");
                        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
                        using (SetupForm form = new SetupForm())
                        {
                            // WinForms skips hidden child controls in DrawToBitmap. Create the
                            // normal form off-screen with no taskbar entry, render, then close.
                            form.StartPosition = FormStartPosition.Manual; form.Location = new Point(-20000, -20000); form.ShowInTaskbar = false;
                            form.Show(); form.PerformLayout(); Application.DoEvents();
                            using (Bitmap bitmap = new Bitmap(form.Width, form.Height)) { form.DrawToBitmap(bitmap, new Rectangle(0, 0, bitmap.Width, bitmap.Height)); bitmap.Save(args[1], System.Drawing.Imaging.ImageFormat.Png); }
                            form.Close();
                        }
                        return 0;
                    }
                    catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
                }
                if (args.Length != 2 || args[0] != "--extract-only") { Console.Error.WriteLine("Usage: setup.exe --extract-only <new absolute directory>"); return 2; }
                try { string target = Installer.Install(args[1], (percent, message) => { }); Console.WriteLine("Installed and verified: " + target); return 0; }
                catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
            }
            Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false); Application.Run(new SetupForm()); return 0;
        }
    }
}
