// Runs in a dedicated worker, including when opened via file://.
function packageWorker() {
    const encode = s => new TextEncoder().encode(s);
    const table = Uint32Array.from({length:256}, (_, n) => {
        for (let i=0; i<8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
        return n;
    });
    function crc32(bytes) {
        let c = 0xffffffff;
        for (let i=0; i<bytes.length; i++) c = table[(c ^ bytes[i]) & 255] ^ (c >>> 8);
        return ~c;
    }

    // ZIP32, stored entries. Preserve UTF-8 filenames in both headers.
    function zip(entries) {
        const parts = [], directory = [];
        let offset = 0, directorySize = 0;
        const now = new Date();
        for (const [path, data] of entries) {
            const name = encode(path);
            const header = new Uint8Array(30);
            const h = new DataView(header.buffer);
            h.setUint32(0, 0x04034b50, true);
            h.setUint16(4, 20, true);
            h.setUint16(6, 0x800, true);
            h.setUint16(10, now.getHours()*2048 + now.getMinutes()*32 + (now.getSeconds()>>1), true);
            h.setUint16(12, (now.getFullYear()-1980)*512 + (now.getMonth()+1)*32 + now.getDate(), true);
            h.setUint32(14, crc32(data), true);
            h.setUint32(18, data.length, true);
            h.setUint32(22, data.length, true);
            h.setUint16(26, name.length, true);
            const central = new Uint8Array(46);
            const c = new DataView(central.buffer);
            c.setUint32(0, 0x02014b50, true);
            c.setUint16(4, 20, true);
            central.set(header.subarray(4), 6);
            c.setUint32(42, offset, true);
            parts.push(header, name, data);
            directory.push(central, name);
            offset += header.length + name.length + data.length;
            directorySize += central.length + name.length;
        }
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true);
        end.setUint16(8, entries.length, true);
        end.setUint16(10, entries.length, true);
        end.setUint32(12, directorySize, true);
        end.setUint32(16, offset, true);
        return new Blob([...parts, ...directory, end], {type:'application/octet-stream'});
    }

    async function pack(file) {
        const subtle = crypto.subtle;
        if (!subtle) throw Error('Open the tool locally or over HTTPS.');
        const random = n => crypto.getRandomValues(new Uint8Array(n));
        const base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
        const key = random(32), macKey = random(32), iv = random(16);
        const aes = await subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']);
        const hmac = await subtle.importKey('raw', macKey, {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
        const plain = await zip([[file.name, new Uint8Array(await file.arrayBuffer())]]).arrayBuffer();
        const digest = await subtle.digest('SHA-256', plain);
        const encrypted = await subtle.encrypt({name:'AES-CBC',iv}, aes, plain);
        // ProfileVersion1 authenticates the IV followed by the ciphertext.
        const content = new Uint8Array(48 + encrypted.byteLength);
        content.set(iv, 32);
        content.set(new Uint8Array(encrypted), 48);
        const mac = await subtle.sign('HMAC', hmac, content.subarray(32));
        content.set(new Uint8Array(mac));
        const name = file.name.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        const xml = [
            '<?xml version="1.0" encoding="utf-8"?>',
            '<ApplicationInfo ToolVersion="1.8.7.0">',
            '  <Name>'+name+'</Name>',
            '  <UnencryptedContentSize>'+plain.byteLength+'</UnencryptedContentSize>',
            '  <FileName>IntunePackage.intunewin</FileName>',
            '  <SetupFile>'+name+'</SetupFile>',
            '  <EncryptionInfo>',
            '    <EncryptionKey>'+base64(key)+'</EncryptionKey>',
            '    <MacKey>'+base64(macKey)+'</MacKey>',
            '    <InitializationVector>'+base64(iv)+'</InitializationVector>',
            '    <Mac>'+base64(mac)+'</Mac>',
            '    <ProfileIdentifier>ProfileVersion1</ProfileIdentifier>',
            '    <FileDigest>'+base64(digest)+'</FileDigest>',
            '    <FileDigestAlgorithm>SHA256</FileDigestAlgorithm>',
            '  </EncryptionInfo>',
            '</ApplicationInfo>'
        ].join('\r\n');
        return zip([
            ['IntuneWinPackage/Contents/IntunePackage.intunewin',content],
            ['IntuneWinPackage/Metadata/Detection.xml',encode(xml)]
        ]);
    }
    self.onmessage = async ({data}) => {
        try {
            const result = await pack(data);
            let signature = '', metadata = null, switchScan = null;
            if (/\.exe$/i.test(data.name)) {
                try {
                    signature = await identifyInstaller(data);
                    if (signature === 'inno') metadata = await InstallerAnalysis.analyze(data);
                } catch { /* Analysis is optional; the package remains valid. */ }
                if (!signature) {
                    try { switchScan = await SwitchAnalysis.scan(data); }
                    catch { /* Keep the fallback help command available. */ }
                }
            }
            self.postMessage({result, signature, metadata, switchScan});
        }
        catch (e) { self.postMessage({error:e.message || 'Packaging failed.'}); }
    };
}

const byId = id => document.getElementById(id);
const drop = byId('drop'), input = byId('fileInput'), save = byId('exportBtn');
const statusLine = byId('status'), clear = byId('clearBtn');
const titleLine = byId('name'), detail = byId('detail');
const initial = [titleLine.textContent, detail.textContent, statusLine.textContent];
let job, url, outputName;
function reset(error) {
    byId('packageSection').classList.toggle('has-file', false);
    resetGuide();
    if (job) job.terminate();
    job = null;
    if (url) URL.revokeObjectURL(url);
    url = null;
    input.value = '';
    save.disabled = true;
    [titleLine.textContent, detail.textContent, statusLine.textContent] = initial;
    statusLine.classList.toggle('error', !!error);
    if (error) statusLine.textContent = error;
}
function convert(files) {
    const file = files[0];
    const count = files.length;
    reset();
    if (count !== 1 || !file) return reset('Select one file at a time.');
    if (!file.size) return reset('Select a non-empty file.');
    if (file.size > 256*1024*1024) return reset('This browser version supports files up to 256 MiB.');
    if (/\.intunewin$/i.test(file.name)) return reset('This file is already an Intune package.');
    if (/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(file.name)) return reset('Choose a valid Windows file name.');
    outputName = file.name.replace(/(.+)\.[^.]+$/, '$1')+'.intunewin';
    byId('packageSection').classList.toggle('has-file', true);
    titleLine.textContent = file.name;
    detail.textContent = (file.size/1048576).toLocaleString('en',{maximumFractionDigits:2})+' MiB';
    statusLine.textContent = 'Creating package…';
    try {
        const script = URL.createObjectURL(new Blob([installerAnalysisFactory.toString(), '\ninstallerAnalysisFactory(self);\n', switchAnalysisFactory.toString(), '\nswitchAnalysisFactory(self);\n', identifyInstaller.toString(), '\n('+packageWorker.toString()+')()'],{type:'text/javascript'}));
        try { job = new Worker(script); } finally { URL.revokeObjectURL(script); }
        job.onerror = () => reset('Packaging failed. Try opening the tool in a recent version of Edge or Chrome.');
        job.onmessage = ({data}) => {
            if (data.error) return reset(data.error);
            job.terminate();
            job = null;
            url = URL.createObjectURL(data.result);
            save.disabled = false;
            detail.textContent = outputName;
            statusLine.textContent = 'Package ready to download.';
            showGuide(file, data.signature, data.metadata, data.switchScan);
        };
        job.postMessage(file);
    } catch { reset('Unable to start the local converter. Check your browser settings.'); }
}
input.onchange = () => convert(input.files);
drop.onclick = () => input.click();
clear.onclick = () => reset();
save.onclick = () => {
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = outputName;
    link.click();
};
document.ondragover = e => { e.preventDefault(); drop.classList.add('active'); };
document.ondragleave = e => { if (!e.relatedTarget) drop.classList.remove('active'); };
document.ondrop = e => {
    e.preventDefault();
    drop.classList.remove('active');
    convert(e.dataTransfer.files);
};
// Read installer markers without executing the file. Only inspect the PE stub
// and start of its overlay, so installers nested in the payload are less likely to match.
async function identifyInstaller(file) {
    const bytes = new Uint8Array(await file.slice(0, 8*1024*1024).arrayBuffer());
    if (bytes.length < 64 || bytes[0] !== 77 || bytes[1] !== 90) return '';
    const view = new DataView(bytes.buffer);
    const pe = view.getUint32(60,true);
    if (pe+24 > bytes.length || view.getUint32(pe,true) !== 0x4550) return '';
    const count = view.getUint16(pe+6,true);
    const first = pe+24+view.getUint16(pe+20,true);
    if (!count || count > 96 || first+count*40 > bytes.length) return '';
    let end = first+count*40;
    const decoder = new TextDecoder('windows-1252');
    for (let i=0; i<count; i++) {
        const pos = first+i*40;
        if (decoder.decode(bytes.subarray(pos,pos+8)) === '.wixburn') return 'burn';
        end = Math.max(end, view.getUint32(pos+20,true)+view.getUint32(pos+16,true));
    }
    const overlay = new Uint8Array(await file.slice(end,end+65536).arrayBuffer());
    if (decoder.decode(overlay).includes('\xef\xbe\xad\xdeNullsoftInst')) return 'nsis';
    const stub = decoder.decode(bytes.subarray(0,Math.min(end+65536,bytes.length)));
    if (/Inno Setup (?:Setup Data|Messages|Setup Loader)/i.test(stub) ||
        stub.includes('I\x00n\x00n\x00o\x00 \x00S\x00e\x00t\x00u\x00p\x00')) return 'inno';
    return '';
}

const guide = byId('guide'), engine = byId('engine'), install = byId('install');
const removeApp = byId('removeApp'), record = byId('record');
const method = byId('method'), defaultMethod = method.textContent;
const switches = {inno:'/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-',nsis:'/S',burn:'/quiet /norestart'};
let detected = '', sourceFile = '', installerMetadata = null, staticSwitchScan = null;
const metadataPanel = byId('metadataPanel');
byId('query').value = "& {\n  $term = Read-Host 'Part of the installed app name'\n  if ([string]::IsNullOrWhiteSpace($term)) { return }\n  $apps = @(foreach ($root in 'HKLM:\\SOFTWARE','HKLM:\\SOFTWARE\\WOW6432Node','HKCU:\\SOFTWARE') {\n    Get-ItemProperty \"$root\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\" -ErrorAction SilentlyContinue |\n      Where-Object { $_.DisplayName -and $_.DisplayName.IndexOf($term,[StringComparison]::OrdinalIgnoreCase) -ge 0 }\n  })\n  if (!$apps.Count) { Write-Host 'No matching app found.'; return }\n  for ($i=0; $i -lt $apps.Count; $i++) {\n    Write-Host ($i+1) $apps[$i].DisplayName $apps[$i].DisplayVersion $apps[$i].Publisher\n  }\n  $choice = Read-Host 'App number'\n  if ($choice -notmatch '^[1-9][0-9]{0,5}$' -or [int]$choice -gt $apps.Count) { return }\n  $app = $apps[([int]$choice-1)]\n  [ordered]@{\n    name = $app.DisplayName\n    version = $app.DisplayVersion\n    key = $app.PSPath.Split([string[]]@('::'),[StringSplitOptions]::None)[-1]\n    quiet = $app.QuietUninstallString\n    uninstall = $app.UninstallString\n    msi = $app.WindowsInstaller\n  } | ConvertTo-Json -Compress\n}";

function clearRule() {
    method.textContent = defaultMethod;
    byId('pathLabel').textContent = 'Path';
    byId('valueLabel').textContent = 'File or folder';
    byId('path').value = byId('value').value = removeApp.value = '';
    byId('match').textContent = byId('copied').textContent = '';
    byId('removeNote').textContent = 'Use the test PC lookup below or check the vendor documentation.';
}
function resetGuide() {
    installerMetadata = null;
    staticSwitchScan = null;
    byId('switchPanel').hidden = byId('switchResult').hidden = true;
    byId('switchCandidates').value = byId('helpCommand').value = byId('helpText').value = '';
    byId('switchStatus').textContent = '';
    byId('pasteHelp').open = false;
    metadataPanel.hidden = true;
    guide.hidden = true;
    byId('lookup').open = false;
    record.value = install.value = engine.value = detected = sourceFile = '';
    clearRule();
}
function currentRecommendation() {
    return engine.value==='inno' && detected==='inno' ? InstallerAnalysis.recommendation(installerMetadata) : null;
}
function renderMetadata() {
    metadataPanel.hidden = !(installerMetadata && engine.value==='inno' && detected==='inno');
    if (metadataPanel.hidden) return;
    byId('appName').textContent = installerMetadata.name;
    byId('appVersion').textContent = installerMetadata.version || 'Not available';
    byId('rawPath').textContent = installerMetadata.rawPath;
    byId('rawExecutable').textContent = installerMetadata.executable || 'Not confirmed';
    byId('rawUninstallDir').textContent = installerMetadata.uninstallDir || 'Not confirmed';
    const suggestion=currentRecommendation();
    byId('metadataNote').textContent = suggestion
        ? 'Read from the compressed installer header. The suggested command targets the folder below on 64-bit Windows in System context; the unmodified installer may use a different path. Check on a pilot PC.'
        : 'Default folder read from the installer, but it cannot be mapped confidently to a machine-wide file rule. Use the test-PC lookup.';
}
function applyAutomaticRule() {
    clearRule();
    const recommendation=currentRecommendation();
    if (!recommendation) {
        method.textContent = 'No reliable automatic file rule. '+defaultMethod;
        return;
    }
    byId('path').value = recommendation.filePath;
    byId('value').value = recommendation.file;
    if (recommendation.uninstallCandidate) {
        removeApp.value = '"'+recommendation.uninstallCandidate+'" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART';
        byId('removeNote').textContent = 'Suggested Inno Setup uninstaller on a standard C: drive (unins000.exe). Verify the actual path and numeric suffix on a test PC; a registry lookup below can replace this suggestion.';
    }
    method.textContent = recommendation.file
        ? 'Rule type: File · Detection method: File or folder exists · Associated with a 32-bit app on 64-bit clients: No. Use with the suggested System installation command. This detects presence, not a particular version.'
        : 'Folder read from metadata; main executable could not be confirmed. Enter the actual installed file, then choose File or folder exists. Associated with a 32-bit app on 64-bit clients: No.';
}
function renderSwitches() {
    const visible=!engine.value && !!sourceFile;
    byId('switchPanel').hidden=!visible;
    if (!visible) return;
    // PowerShell invocation; escape a literal apostrophe in the filename.
    byId('helpCommand').value="& '.\\"+sourceFile.replaceAll("'","''")+"' /?";
    const pasted=SwitchAnalysis.fromHelp(byId('helpText').value);
    const staticResults=staticSwitchScan?.candidates||[];
    const combined=new Map();
    // Prefer the pasted help when a candidate appears in both sources.
    for (const candidate of [...pasted,...staticResults]) if (!combined.has(candidate.token)) combined.set(candidate.token,candidate);
    const results=[...combined.values()].slice(0,30);
    const scope=staticSwitchScan?.scannedBytes
        ? (staticSwitchScan.scannedBytes===staticSwitchScan.totalBytes?'Whole executable scanned.':'First and last 16 MiB scanned; middle not inspected.')
        : (staticSwitchScan?.reason==='not-pe'?'No valid Windows PE header found.':'Static switch analysis not available.');
    const finding=staticResults.length
        ? staticResults.length+' possible switch string(s) found. These may not be accepted by the installer.'
        : staticSwitchScan?.scannedBytes ? 'No plausible switch strings found in the inspected data. Compressed installers may hide their options.'
        : 'Use the vendor documentation or the help command on a test PC.';
    byId('switchStatus').textContent=scope+' '+finding+(byId('helpText').value.trim()?' Pasted help: '+pasted.length+' candidate(s).':'');
    byId('switchResult').hidden=!results.length;
    byId('switchCandidates').value=results.map(r=>r.token+'  ['+r.source+']  '+r.evidence).join('\n');
}
byId('helpText').oninput=()=>{renderSwitches();updateButtons();};
function updateInstall() {
    const flags = switches[engine.value];
    const recommendation=currentRecommendation();
    install.value = '"'+sourceFile+'"' + (flags ? ' '+flags : '') + (recommendation?' '+recommendation.installArgs:'');
    byId('confidence').textContent = flags
        ? (engine.value === detected ? 'Installer signature found. ' : 'Manually selected. ')+
            (recommendation?'Install behavior: System (64-bit Windows). /ALLUSERS and /DIR align the proposed path with the file rule. ': '')+'Verify the suggested switches with the vendor.'
        : 'No confirmed silent switches. Add the vendor’s arguments before copying or select a known installer type.';
    renderMetadata();
    renderSwitches();
    applyAutomaticRule();
    updateButtons();
}
function showGuide(file, signature, metadata, switchScan) {
    if (!/\.exe$/i.test(file.name)) return;
    sourceFile = file.name;
    detected = engine.value = signature || '';
    installerMetadata = metadata || null;
    staticSwitchScan = switchScan || null;
    updateInstall();
    guide.hidden = false;
}
engine.onchange = () => {record.value='';updateInstall();};
function updateButtons() {
    for (const button of guide.querySelectorAll('[data-copy]')) {
        const input = byId(button.dataset.copy);
        button.disabled = !input.value.trim() || (input===install && input.value.trim()==='"'+sourceFile+'"');
    }
}
record.oninput = () => {
    applyAutomaticRule();
    try {
        if (!record.value.trim()) return;
        const r = JSON.parse(record.value);
        const keyPattern = /^(HKEY_LOCAL_MACHINE|HKEY_CURRENT_USER)\\SOFTWARE\\(WOW6432Node\\)?Microsoft\\Windows\\CurrentVersion\\Uninstall\\[^\\\r\n]+$/i;
        if (typeof r.name !== 'string' || typeof r.key !== 'string' || !keyPattern.test(r.key)) throw Error();
        const key = r.key.split('\\').pop();
        const user = /^HKEY_CURRENT_USER/i.test(r.key);
        const wow = /\\WOW6432Node\\/i.test(r.key);
        byId('match').textContent = 'Selected '+r.name+' '+(r.version || '')+'. Confirm this is the correct app.';
        byId('pathLabel').textContent = 'Key path';
        byId('valueLabel').textContent = 'Value name';
        byId('path').value = r.key.replace(/\\WOW6432Node\\/i,'\\');
        byId('value').value = 'DisplayName';
        method.textContent = 'Choose Registry → Value exists. Associated with a 32-bit app on 64-bit clients: '+(wow?'Yes':'No')+
            '. '+(user?'Per-user entry. Verify the user context. ':'')+'This checks presence only. Verify the key stays the same across versions.';
        let cmd = typeof r.quiet === 'string' ? r.quiet.trim() : '';
        let note = 'From QuietUninstallString. Check the command and its scope before use.';
        if (Number(r.msi)===1 && /^\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}$/i.test(key)) {
            cmd = 'msiexec.exe /x '+key+' /qn /norestart';
            note = 'Based on the registered MSI product code. Verify it removes the entire app.';
        } else if (!cmd && typeof r.uninstall === 'string') {
            cmd = r.uninstall.trim();
            note = 'Registered uninstall command. Confirm silent switches before use.';
            if (/^"[A-Z]:\\[^"]+\\unins\d{3}\.exe"$/i.test(cmd) && engine.value==='inno') {
                cmd += ' /VERYSILENT /SUPPRESSMSGBOXES /NORESTART';
            } else if (/^"[A-Z]:\\[^"]+\.exe"$/i.test(cmd) && engine.value==='nsis') {
                cmd += ' /S';
            }
        }
        if (/[\r\n]|%[^%]+%/.test(cmd)) {
            cmd = '';
            note = 'Check the registered command for variables or line breaks. Enter a verified absolute command.';
        }
        removeApp.value = cmd;
        if (cmd || note.startsWith('Check')) byId('removeNote').textContent = note;
    } catch { byId('match').textContent = 'Paste the complete JSON object from the PowerShell lookup.'; }
    finally { updateButtons(); }
};
guide.addEventListener('input', () => { byId('copied').textContent = ''; updateButtons(); });
for (const button of guide.querySelectorAll('[data-copy]')) {
    button.onclick = async () => {
        const field = byId(button.dataset.copy);
        try {
            await navigator.clipboard.writeText(field.value);
            button.textContent = 'Copied';
            setTimeout(()=>button.textContent='Copy',1500);
        } catch {
            field.focus();
            field.select();
            byId('copied').textContent = 'Press Ctrl+C or ⌘C to copy the selection.';
        }
    };
}
