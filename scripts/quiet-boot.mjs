import { readFile, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function quietBootCommandLine(contents) {
    const lines = contents.replace(/\r\n/g, '\n').split('\n');
    if (lines.at(-1) === '') lines.pop();
    if (lines.length !== 1 || !lines[0].trim()) throw new Error('The Pi boot command line must contain exactly one nonempty line.');
    if (/["'\\]/.test(lines[0])) throw new Error('Quoted or escaped boot arguments require manual inspection.');
    const tokens = lines[0].trim().split(/\s+/);
    if (tokens.some(token => /^(?:nosplash|plymouth\.enable=0|loglevel=)/.test(token))) {
        throw new Error('Existing boot options conflict with quiet splash. Inspect the command line manually.');
    }
    const additions = ['quiet', 'splash'].filter(token => !tokens.includes(token));
    return `${lines[0]}${additions.length ? ` ${additions.join(' ')}` : ''}\n`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        if (process.argv.length !== 4) throw new Error('Usage: node quiet-boot.mjs INPUT OUTPUT');
        const result = quietBootCommandLine(await readFile(process.argv[2], 'utf8'));
        await writeFile(process.argv[3], result, { flag: 'wx', mode: 0o600 });
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

export { quietBootCommandLine };
