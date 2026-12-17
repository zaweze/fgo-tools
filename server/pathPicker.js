// 通过运行服务的本机系统对话框选择文件/目录，返回绝对路径。
// 浏览器出于安全限制无法读取本地选择项的完整路径，因此由服务端弹出系统窗口。
const {execFile} = require('child_process');

let picking = false;

function buildPickerCommand(type, platform = process.platform) {
    const isDirectory = type === 'directory';
    const title = isDirectory ? '选择账号数据目录' : '选择 adb.exe';
    if (platform === 'win32') {
        const dialogSetup = isDirectory ? `
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '${title}'
$dialog.ShowNewFolderButton = $true
` : `
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = '${title}'
$dialog.Filter = 'adb.exe|adb.exe|可执行文件 (*.exe)|*.exe|所有文件 (*.*)|*.*'
$dialog.CheckFileExists = $true
$dialog.Multiselect = $false
`;
        const selectedValue = isDirectory ? '$dialog.SelectedPath' : '$dialog.FileName';
        // 可见的 TopMost owner 必须位于屏幕内，系统文件对话框才会继承置顶，避免被浏览器盖住
        const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$script:owner = New-Object System.Windows.Forms.Form
$script:owner.Text = '${title}'
$script:owner.TopMost = $true
$script:owner.Width = 340
$script:owner.Height = 96
$script:owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$label = New-Object System.Windows.Forms.Label
$label.Text = '正在打开系统选择窗口...'
$label.Dock = [System.Windows.Forms.DockStyle]::Fill
$label.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$script:owner.Controls.Add($label)
$script:selectedPath = ''
$script:errorMessage = ''
$script:owner.Add_Shown({
    try {
${dialogSetup}
        if ($dialog.ShowDialog($script:owner) -eq [System.Windows.Forms.DialogResult]::OK) {
            $script:selectedPath = ${selectedValue}
        }
    } catch {
        $script:errorMessage = $_.Exception.Message
    } finally {
        $script:owner.Close()
    }
})
[void]$script:owner.ShowDialog()
if ($script:errorMessage) {
    [Console]::Error.WriteLine($script:errorMessage)
    exit 1
}
if ($script:selectedPath) { [Console]::Out.Write($script:selectedPath) }
`;
        return {
            command: 'powershell.exe',
            args: ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
        };
    }
    if (platform === 'darwin') {
        const script = isDirectory
            ? `POSIX path of (choose folder with prompt "${title}")`
            : `POSIX path of (choose file with prompt "${title}")`;
        return {command: 'osascript', args: ['-e', script]};
    }
    if (isDirectory) {
        return {command: 'zenity', args: ['--file-selection', '--directory', `--title=${title}`]};
    }
    return {command: 'zenity', args: ['--file-selection', `--title=${title}`]};
}

function isPickerCancel(error, stderr, platform) {
    if (!error) return false;
    if (platform === 'win32') return false;
    const text = `${stderr || ''} ${error.message || ''}`.toLowerCase();
    return text.includes('user canceled') || text.includes('cancel') || text.includes('annul');
}

function pickPath(type) {
    if (type !== 'directory' && type !== 'file') {
        return Promise.reject(new Error('无效的选择类型'));
    }
    if (picking) {
        const error = new Error('已有一个选择窗口打开，请先完成或关闭');
        error.code = 'PICKER_BUSY';
        return Promise.reject(error);
    }
    picking = true;
    const platform = process.platform;
    const {command, args} = buildPickerCommand(type, platform);
    return new Promise((resolve, reject) => {
        execFile(command, args, {
            encoding: 'utf8',
            windowsHide: true,
            maxBuffer: 1024 * 1024
        }, (error, stdout, stderr) => {
            picking = false;
            if (error) {
                if (isPickerCancel(error, stderr, platform)) {
                    resolve(null);
                    return;
                }
                const detail = String(stderr || error.message || '').trim();
                reject(new Error(detail || '无法打开系统选择窗口'));
                return;
            }
            const selected = String(stdout || '').replace(/\r?\n$/, '');
            resolve(selected || null);
        });
    });
}

module.exports = {buildPickerCommand, isPickerCancel, pickPath};
