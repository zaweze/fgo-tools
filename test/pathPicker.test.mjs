import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {buildPickerCommand, isPickerCancel, pickPath} = require('../server/pathPicker.js');

test('路径选择器：Windows 使用 PowerShell 系统目录/文件对话框', () => {
    const dir = buildPickerCommand('directory', 'win32');
    assert.equal(dir.command, 'powershell.exe');
    assert.ok(dir.args.includes('-STA'));
    const dirScript = Buffer.from(dir.args[dir.args.length - 1], 'base64').toString('utf16le');
    assert.match(dirScript, /FolderBrowserDialog/);
    assert.match(dirScript, /选择账号数据目录/);
    assert.match(dirScript, /TopMost = \$true/);
    assert.match(dirScript, /Add_Shown/);
    assert.match(dirScript, /ShowDialog\(\$script:owner\)/);

    const file = buildPickerCommand('file', 'win32');
    assert.equal(file.command, 'powershell.exe');
    const fileScript = Buffer.from(file.args[file.args.length - 1], 'base64').toString('utf16le');
    assert.match(fileScript, /OpenFileDialog/);
    assert.match(fileScript, /adb\.exe/);
    assert.match(fileScript, /TopMost = \$true/);
});

test('路径选择器：平台命令与参数校验', async () => {
    const darwin = buildPickerCommand('directory', 'darwin');
    assert.equal(darwin.command, 'osascript');
    assert.match(darwin.args[1], /choose folder/);

    const linux = buildPickerCommand('file', 'linux');
    assert.equal(linux.command, 'zenity');
    assert.ok(linux.args.includes('--file-selection'));
    assert.equal(isPickerCancel(new Error('x'), 'User canceled', 'darwin'), true);
    assert.equal(isPickerCancel(new Error('x'), '', 'linux'), false);

    await assert.rejects(() => pickPath('invalid'), /无效的选择类型/);
});
