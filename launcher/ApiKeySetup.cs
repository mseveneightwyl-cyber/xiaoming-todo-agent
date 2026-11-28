using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

internal sealed class ApiKeyStore
{
    private readonly string file;

    internal ApiKeyStore(string file)
    {
        this.file = file;
    }

    internal string Load()
    {
        try
        {
            byte[] secret = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
            try { return Encoding.UTF8.GetString(secret); }
            finally { Array.Clear(secret, 0, secret.Length); }
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
        catch (CryptographicException) { return null; }
    }

    internal void Save(string key)
    {
        byte[] secret = Encoding.UTF8.GetBytes(key);
        byte[] protectedKey;
        try { protectedKey = ProtectedData.Protect(secret, null, DataProtectionScope.CurrentUser); }
        finally { Array.Clear(secret, 0, secret.Length); }

        string directory = Path.GetDirectoryName(file);
        Directory.CreateDirectory(directory);
        string temporary = Path.Combine(directory, Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            File.WriteAllBytes(temporary, protectedKey);
            if (File.Exists(file)) File.Replace(temporary, file, null);
            else File.Move(temporary, file);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }
}

internal sealed class ApiKeyDialog : Form
{
    private readonly TextBox input;

    internal string ApiKey { get; private set; }

    internal ApiKeyDialog(ApiKeyStore store)
    {
        Text = "设置小明";
        Font = new Font(SystemFonts.MessageBoxFont.FontFamily, 11);
        ClientSize = new Size(440, 194);
        StartPosition = FormStartPosition.CenterParent;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MinimizeBox = false;
        MaximizeBox = false;
        ShowInTaskbar = false;
        AutoScaleMode = AutoScaleMode.Font;

        var instruction = new Label
        {
            Text = "输入 DeepSeek API Key，保存后会直接启动小明。",
            Location = new Point(20, 18),
            Size = new Size(400, 24)
        };
        var label = new Label { Text = "API Key", Location = new Point(20, 53), Size = new Size(400, 24) };
        input = new TextBox
        {
            AccessibleName = "DeepSeek API Key",
            Location = new Point(20, 78),
            Width = 400,
            UseSystemPasswordChar = true,
            MaxLength = 512,
            TabIndex = 0
        };
        var guidance = new Label
        {
            Text = "密钥会加密保存在当前 Windows 账号下。",
            ForeColor = SystemColors.GrayText,
            Location = new Point(20, 113),
            Size = new Size(400, 24)
        };
        var cancel = new Button
        {
            Text = "取消",
            DialogResult = DialogResult.Cancel,
            Location = new Point(224, 146),
            Size = new Size(82, 32),
            TabIndex = 1
        };
        var save = new Button
        {
            Text = "保存并启动",
            Location = new Point(314, 146),
            Size = new Size(106, 32),
            Enabled = false,
            TabIndex = 2
        };
        input.TextChanged += (sender, args) =>
        {
            string value = input.Text.Trim();
            save.Enabled = value.Length > 0 && !value.Any(char.IsWhiteSpace) && !value.Any(char.IsControl);
        };
        save.Click += (sender, args) =>
        {
            string key = input.Text.Trim();
            try
            {
                store.Save(key);
            }
            catch (Exception error)
            {
                if (!(error is IOException || error is UnauthorizedAccessException || error is CryptographicException))
                    throw;
                MessageBox.Show(this, "密钥未能保存。请检查当前 Windows 账号能否写入应用数据目录，再重试。",
                    Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            ApiKey = key;
            input.Clear();
            DialogResult = DialogResult.OK;
        };
        AcceptButton = save;
        CancelButton = cancel;
        Controls.AddRange(new Control[] { instruction, label, input, guidance, cancel, save });
    }
}
