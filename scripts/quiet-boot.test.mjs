import test from 'node:test';
import assert from 'node:assert/strict';
import { quietBootCommandLine } from './quiet-boot.mjs';

test('quiet boot preserves existing kernel arguments and adds each splash option once', () => {
    const input = 'console=serial0,115200 console=tty1 root=PARTUUID=example rootwait\n';
    const output = quietBootCommandLine(input);
    assert.equal(output, 'console=serial0,115200 console=tty1 root=PARTUUID=example rootwait quiet splash\n');
    assert.equal(quietBootCommandLine(output), output);
    assert.equal(quietBootCommandLine('root=a  rootwait  \n'), 'root=a  rootwait   quiet splash\n');
});

test('quiet boot refuses malformed command lines and conflicting options', () => {
    for (const input of ['', 'root=a\nroot=b\n', 'root=a nosplash', 'root=a plymouth.enable=0', 'root=a loglevel=0', 'root=a key="quoted value"']) {
        assert.throws(() => quietBootCommandLine(input));
    }
});
