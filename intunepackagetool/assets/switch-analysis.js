/* Candidate switch discovery for unknown Windows EXEs. This is a static string
 * scan, not an installer execution or a proof that a switch is supported. */
function switchAnalysisFactory(root) {
    'use strict';
    const MAX_SCAN = 32 * 1024 * 1024;
    const BLOCK = 1024 * 1024;
    const OVERLAP = 512;
    const MAX_RESULTS = 30;
    const MAX_TRACKED = 512;
    const knownNames = new Set(('? h help usage s q silent verysilent quiet passive unattended ' +
        'unattend nointeraction noninteractive nointeractive noconsole no-ui noui ' +
        'sall spb rs rps msi qn qb install uninstall remove repair update upgrade ' +
        'extract extractonly layout dir target log logfile l norestart no-restart ' +
        'suppressmsgboxes sp- allusers currentuser accept-eula accepteula eula ' +
        'force restart prompt noconfirm nosplash no-launch skip-launch').split(' '));
    const unattended = /^(?:silent|verysilent|quiet|passive|unattend(?:ed)?|no[-]?ui|noninteractive|nointeractive|nointeraction|sall|spb|qn|qb|norestart|no-restart|suppressmsgboxes|accept-eula|accepteula)$/i;
    const helpWords = /\b(?:usage|syntax|options|switches|arguments|parameters|command[ -]line)\b/i;
    const descriptionWords = /\b(?:install(?:ation)?|uninstall|remove|silent|quiet|restart|extract|log(?:ging)?|setup|display|mode|enable|disable|print|path|folder|directory|version|help|repair|update|license|accept|skip|suppress)\b/i;
    // Delimit options: not part of a URL, filesystem path or longer identifier.
    const tokenPattern = /(?:^|[\s"'`([,;|])((?:--?|\/)(?:\?|[A-Za-z][A-Za-z0-9_-]{0,39}))(?=$|[\s"'`\])>,;|:=])/g;
    function gather(line, source, found, pasted=false, delimited=false) {
        if (!line || (!line.includes('/') && !line.includes('-'))) return;
        tokenPattern.lastIndex=0;
        const trimmed=line.trim();
        const helpContext=helpWords.test(line);
        let match;
        while ((match=tokenPattern.exec(line))) {
            const token=match[1], name=token.replace(/^(?:--?|\/)/,'');
            // Avoid slash-prefixed paths like /foo:123 or /foo/xxx; the latter
            // is rejected by the token boundary. Don't include lone punctuation.
            const known=knownNames.has(name.toLowerCase());
            const standalone=trimmed===token || trimmed==='"'+token+'"' || trimmed==="'"+token+"'";
            const optionStart=trimmed.startsWith(token) && /^[\s:=,]/.test(trimmed.slice(token.length));
            const hasDescription=optionStart && descriptionWords.test(trimmed.slice(token.length));
            const helpLike=helpContext || hasDescription;
            if (!pasted && !(known && (standalone && delimited || helpLike) || !known && helpLike && !standalone)) continue;
            if (!pasted && name.length===1 && !standalone && !helpLike) continue;
            if (!known && !pasted && name.length<3 && !helpContext) continue;
            const existing=found.get(token);
            let score=(pasted?40:0)+(known?10:0)+(helpLike?8:0)+(standalone?5:0)+(unattended.test(name)?6:0);
            if (source==='UTF-16LE') score++;
            if (existing && existing.score>=score) continue;
            if (!existing && found.size>=MAX_TRACKED) continue;
            const at=match.index+(match[0].length-token.length);
            const start=Math.max(0,at-45), end=Math.min(line.length,at+token.length+100);
            const evidence=(start?'…':'')+line.slice(start,end).trim()+(end<line.length?'…':'');
            found.set(token,{token,source,evidence,score});
        }
    }
    function scanText(str, source, found) {
        // Bounded printable runs keep potentially huge or random binary text small.
        for (const match of str.matchAll(/[\x20-\x7e\t]{2,512}/g)) {
            const before=str[match.index-1], after=str[match.index+match[0].length];
            const delimited=/[\x00\r\n]/.test(before||'') && /[\x00\r\n]/.test(after||'');
            gather(match[0],source,found,false,delimited);
        }
    }
    function sorted(found) {
        return Array.from(found.values()).sort((a,b)=>b.score-a.score || a.token.localeCompare(b.token)).slice(0,MAX_RESULTS);
    }
    async function scan(file) {
        const head=new Uint8Array(await file.slice(0,65536).arrayBuffer());
        const result={candidates:[],scannedBytes:0,totalBytes:file.size,reason:''};
        if (head.length<64 || head[0]!==77 || head[1]!==90) {result.reason='not-pe';return result;}
        const pe=new DataView(head.buffer).getUint32(60,true);
        // PE signature may be farther away than the initial sample.
        if (pe>file.size-4) {result.reason='not-pe';return result;}
        const signature=new Uint8Array(await file.slice(pe,pe+4).arrayBuffer());
        if (signature.length!==4 || signature[0]!==80 || signature[1]!==69 || signature[2]!==0 || signature[3]!==0) {result.reason='not-pe';return result;}
        const found=new Map(), narrow=new TextDecoder('windows-1252'), wide=new TextDecoder('utf-16le');
        const ranges=file.size<=MAX_SCAN?[[0,file.size]]:[[0,MAX_SCAN/2],[file.size-MAX_SCAN/2,file.size]];
        for (const [start,end] of ranges) {
            for (let p=start;p<end;p+=BLOCK) {
                const bytes=new Uint8Array(await file.slice(p,Math.min(end,p+BLOCK+OVERLAP)).arrayBuffer());
                // ASCII strings and both possible UTF-16LE alignments.
                scanText(narrow.decode(bytes),'ASCII',found);
                scanText(wide.decode(bytes.subarray(0,bytes.length-(bytes.length%2))),'UTF-16LE',found);
                if(bytes.length>2) scanText(wide.decode(bytes.subarray(1,bytes.length-((bytes.length-1)%2))),'UTF-16LE',found);
                result.scannedBytes+=Math.min(BLOCK,end-p);
            }
        }
        result.candidates=sorted(found);return result;
    }
    function fromHelp(text) {
        const found=new Map();
        for (const line of String(text||'').slice(0,65536).split(/\r?\n/)) gather(line.slice(0,4000),'Pasted help',found,true);
        return sorted(found);
    }
    root.SwitchAnalysis={scan,fromHelp};
}
switchAnalysisFactory(typeof self!=='undefined'?self:globalThis);
