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
        try { self.postMessage({result:await pack(data)}); }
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
    titleLine.textContent = file.name;
    detail.textContent = (file.size/1048576).toLocaleString('en',{maximumFractionDigits:2})+' MiB';
    statusLine.textContent = 'Creating package…';
    try {
        const script = URL.createObjectURL(new Blob(['('+packageWorker.toString()+')()'],{type:'text/javascript'}));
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
