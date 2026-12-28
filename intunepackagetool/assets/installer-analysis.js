/* Static Inno Setup metadata reader. No installer is executed or uploaded.
 * Handles the Unicode 6.0–6.2 header layout with a validated LZMA1 block.
 * Unsupported formats fail closed, leaving the manual/test-PC lookup available.
 */
function installerAnalysisFactory(root) {
    'use strict';
    const MAX_COMPRESSED = 16 * 1024 * 1024;
    const MAX_OUTPUT = 8 * 1024 * 1024;
    const SIGNATURE = new TextEncoder().encode('Inno Setup Setup Data (');
    const utf16 = new TextDecoder('utf-16le', {fatal:true});
    const ascii = new TextDecoder('ascii');
    const crcTable = Uint32Array.from({length:256}, (_, n) => {
        for (let i=0;i<8;i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
        return n;
    });
    function crc32(bytes) {
        let c = 0xffffffff;
        for (const byte of bytes) c = (c >>> 8) ^ crcTable[(c ^ byte) & 255];
        return (~c) >>> 0;
    }
    function u32(bytes, offset) {
        if (offset < 0 || offset + 4 > bytes.length) throw Error('Truncated metadata');
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
    }
    function find(bytes, needle, from=0) {
        // Scan the first byte using the native typed-array method, then verify.
        for (let i=bytes.indexOf(needle[0], from); i>=0 && i+needle.length<=bytes.length; i=bytes.indexOf(needle[0], i+1)) {
            let j=1;
            while (j<needle.length && bytes[i+j]===needle[j]) j++;
            if (j===needle.length) return i;
        }
        return -1;
    }
    function encode16(value) {
        const bytes = new Uint8Array(value.length * 2);
        for (let i=0; i<value.length; i++) {
            const ch=value.charCodeAt(i); bytes[i*2]=ch&255; bytes[i*2+1]=ch>>>8;
        }
        return bytes;
    }
    // Raw LZMA1 range decoder, bounded to prevent an installer from exhausting memory.
    function decodeLzma(bytes) {
        if (bytes.length < 10 || bytes[0] >= 225 || bytes[5]!==0) throw Error('Unsupported LZMA header');
        const lc=bytes[0]%9, lp=Math.floor(bytes[0]/9)%5, pb=Math.floor(bytes[0]/45);
        const dictionary=Math.max(4096, u32(bytes,1));
        if (lc+lp>4 || pb>4) throw Error('Unsupported LZMA properties');
        let cursor=6, range=0xffffffff, code=0;
        for (let i=0;i<4;i++) code=((code<<8)|bytes[cursor++])>>>0;
        function normalize() {
            if (range < 0x1000000) {
                if (cursor>=bytes.length) throw Error('Truncated LZMA data');
                range=(range<<8)>>>0; code=((code<<8)|bytes[cursor++])>>>0;
            }
        }
        const model=n=>new Uint16Array(n).fill(1024);
        function bit(probs,i) {
            const p=probs[i];
            if (p===undefined) throw Error('Invalid LZMA model');
            const bound=((range>>>11)*p)>>>0;
            let b;
            if (code<bound) { range=bound; probs[i]=p+((2048-p)>>>5); b=0; }
            else { range=(range-bound)>>>0; code=(code-bound)>>>0; probs[i]=p-(p>>>5); b=1; }
            normalize(); return b;
        }
        function tree(probs, offset, count) {
            let symbol=1;
            for (let i=0;i<count;i++) symbol=(symbol<<1)|bit(probs,offset+symbol);
            return symbol-(1<<count);
        }
        function reverse(probs, offset, count) {
            let symbol=1,result=0;
            for (let i=0;i<count;i++) {const b=bit(probs,offset+symbol);symbol=(symbol<<1)|b;result|=b<<i;}
            return result;
        }
        function direct(count) {
            let result=0;
            for (let i=0;i<count;i++) {
                range>>>=1; let b=0;
                if (code>=range) {code=(code-range)>>>0;b=1;}
                result=result*2+b; normalize();
            }
            return result;
        }
        const positions=1<<pb, posMask=positions-1;
        const isMatch=model(12*positions), isRep=model(12), isRepG0=model(12), isRepG1=model(12), isRepG2=model(12), isRep0Long=model(12*positions);
        const literals=model(0x300<<(lc+lp)), slots=model(4*64), distances=model(114), align=model(16);
        function lengthDecoder() {
            const choice=model(2), low=model(positions*8), mid=model(positions*8), high=model(256);
            return ps=>!bit(choice,0)?tree(low,ps*8,3):!bit(choice,1)?8+tree(mid,ps*8,3):16+tree(high,0,8);
        }
        const matchLen=lengthDecoder(), repLen=lengthDecoder();
        const out=new Uint8Array(MAX_OUTPUT);
        let p=0,state=0,r0=0,r1=0,r2=0,r3=0;
        while (p<out.length) {
            const ps=p&posMask, sp=state*positions+ps;
            if (!bit(isMatch,sp)) {
                const prev=p?out[p-1]:0;
                const offset=0x300*(((p&((1<<lp)-1))<<lc)+(prev>>>(8-lc)));
                let symbol=1;
                if (state>=7) {
                    if (r0>=p) throw Error('Invalid LZMA distance');
                    let match=out[p-r0-1];
                    while (symbol<0x100) {
                        const m=match>>>7; match=(match<<1)&255;
                        const b=bit(literals,offset+0x100+(m<<8)+symbol);
                        symbol=(symbol<<1)|b;
                        if (m!==b) break;
                    }
                }
                while (symbol<0x100) symbol=(symbol<<1)|bit(literals,offset+symbol);
                out[p++]=symbol&255;
                state=state<4?0:state<10?state-3:state-6;
                continue;
            }
            let count;
            if (bit(isRep,state)) {
                if (!bit(isRepG0,state)) {
                    if (!bit(isRep0Long,sp)) {state=state<7?9:11;count=1;}
                } else {
                    let d;
                    if (!bit(isRepG1,state)) d=r1;
                    else {if (!bit(isRepG2,state)) d=r2; else {d=r3;r3=r2;} r2=r1;}
                    r1=r0;r0=d;
                }
                if (count===undefined) {count=repLen(ps)+2;state=state<7?8:11;}
            } else {
                r3=r2;r2=r1;r1=r0;
                count=matchLen(ps)+2;state=state<7?7:10;
                const slot=tree(slots,Math.min(count-2,3)*64,6);
                if (slot<4) r0=slot;
                else {
                    const bits=(slot>>>1)-1;
                    let d=(2+(slot&1))*2**bits;
                    if (slot<14) d+=reverse(distances,d-slot-1,bits);
                    else d+=direct(bits-4)*16+reverse(align,0,4);
                    if (d===0xffffffff) return out.subarray(0,p);
                    r0=d;
                }
            }
            if (r0>=p || r0>=dictionary || p+count>out.length) throw Error('Invalid or oversized LZMA data');
            while(count--) {out[p]=out[p-r0-1];p++;}
        }
        throw Error('Metadata exceeds analysis limit');
    }
    async function readBlock(file, position) {
        const header=new Uint8Array(await file.slice(position,position+9).arrayBuffer());
        if (header.length!==9 || crc32(header.subarray(4))!==u32(header,0)) throw Error('Invalid block header');
        const size=u32(header,4), compressed=header[8];
        if (!size || size>MAX_COMPRESSED || position+9+size>file.size || compressed!==1) throw Error('Unsupported block format');
        const stream=new Uint8Array(await file.slice(position+9,position+9+size).arrayBuffer());
        const output=new Uint8Array(size);let offset=0;
        for (let i=0;i<stream.length;i+=4100) {
            const chunk=stream.subarray(i+4,Math.min(i+4100,stream.length));
            if (!chunk.length || crc32(chunk)!==u32(stream,i)) throw Error('Invalid block checksum');
            output.set(chunk,offset);offset+=chunk.length;
        }
        return decodeLzma(output.subarray(0,offset));
    }
    function readMetadata(data, format) {
        let p=0; const fields=[];
        // First 16 length-prefixed UTF-16 strings in the Unicode 6.0–6.2 setup header.
        for (let i=0;i<16;i++) {
            const length=u32(data,p);p+=4;
            if (length>65536 || length%2 || p+length>data.length) throw Error('Unsupported setup header layout');
            const value=utf16.decode(data.subarray(p,p+length));p+=length;
            if (/[\u0000-\u001f]/.test(value)) throw Error('Invalid setup header field');
            fields.push(value);
        }
        const [name, fullName, appId,,,,,,,version,rawPath,,,,,icon]=fields;
        if (!name || !rawPath || (!/^\{[^}]+\}\\/.test(rawPath) && !/^[a-z]:\\/i.test(rawPath))) throw Error('Unknown install path');
        // The uninstall display icon is a useful candidate, but only offer it if
        // it also occurs as a length-prefixed standalone path later in the metadata.
        const match=icon.match(/^\{app\}\\([^\\/:*?"<>|{}\r\n]+(?:\\[^\\/:*?"<>|{}\r\n]+)*\.exe)(?:,\s*-?\d+)?$/i);
        let executable='';
        if (match) {
            const candidate=encode16('{app}\\'+match[1]);
            for (let where=find(data,candidate,p);where>=0;where=find(data,candidate,where+1)) {
                if (where>=4 && u32(data,where-4)===candidate.length) {executable=match[1];break;}
            }
        }
        return {format,name,fullName,appId,version,rawPath,executable,uninstallDir:fields[13]};
    }
    // Scan the whole file in overlapping chunks (metadata may be near the end).
    async function analyze(file) {
        const chunkSize=4*1024*1024;
        let supported=0;
        for (let start=0;start<file.size;start+=chunkSize) {
            const bytes=new Uint8Array(await file.slice(start,Math.min(file.size,start+chunkSize+63)).arrayBuffer());
            for (let where=find(bytes,SIGNATURE);where>=0 && where<chunkSize;where=find(bytes,SIGNATURE,where+1)) {
                const pos=start+where;
                const header=new Uint8Array(await file.slice(pos,pos+64).arrayBuffer());
                if (header.length!==64) continue;
                const zero=header.indexOf(0);
                if (zero<0) continue;
                const text=ascii.decode(header.subarray(0,zero));
                if (!/^Inno Setup Setup Data \(6\.[012]\.\d+\) \(u\)$/.test(text)) continue;
                if (++supported>32) throw Error('Too many candidate headers');
                try {return readMetadata(await readBlock(file,pos+64),text);}
                catch { /* The same marker can occur inside the loader. Try the next candidate. */ }
            }
        }
        return null;
    }
    const validSegment=s=>!!s && !/^[. ]|[. ]$|[\x00-\x1f<>:"/\\|?*{}%]/.test(s) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s);
    function recommendation(info) {
        if (!info) return null;
        const path=info.rawPath.match(/^\{(autopf|pf|pf64|pf32|commonpf|commonpf64|commonpf32)\}\\(.+)$/i);
        if (!path || !path[2].split('\\').every(validSegment)) return null;
        const x86=/32$/i.test(path[1]);
        const programFiles=x86?'%ProgramFiles(x86)%':'%ProgramFiles%';
        const constant=x86?'{commonpf32}':'{commonpf64}';
        let relative=info.executable;
        if (!relative || !relative.split('\\').every(validSegment)) relative='';
        const parts=relative?relative.split('\\'):[];
        const file=parts.pop()||'';
        const folder=programFiles+'\\'+path[2];
        // An Inno uninstaller normally has the numeric suffix 000. Only offer a
        // candidate if the metadata describes the uninstaller directory relative to {app}.
        const uninstallMatch=(info.uninstallDir||'').match(/^\{app\}(?:\\(.+))?$/i);
        let uninstallCandidate='';
        if (uninstallMatch && (!uninstallMatch[1] || uninstallMatch[1].split('\\').every(validSegment))) {
            // Intune does not expand environment variables in the uninstall command.
            const defaultWindowsFolder=x86?'C:\\Program Files (x86)':'C:\\Program Files';
            uninstallCandidate=[defaultWindowsFolder,path[2],...(uninstallMatch[1]?[uninstallMatch[1]]:[]),'unins000.exe'].join('\\');
        }
        return {folder, filePath:[folder,...parts].join('\\'), file, uninstallCandidate,
            installArgs:'/ALLUSERS /DIR="expand:'+constant+'\\'+path[2]+'"',
            target:'64-bit Windows, system / all users'};
    }
    root.InstallerAnalysis={analyze,recommendation};
}
installerAnalysisFactory(typeof self!=='undefined'?self:globalThis);
