import { createKioskManager } from '../modules/db/services/kiosk.services.mjs';

let input = '';
for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 32) throw new Error('Invalid PIN input.');
}
try {
    createKioskManager().setPin(input.replace(/\r?\n$/, ''));
    console.log('Owner PIN configured.');
} catch (error) {
    if (error.code === 'EEXIST') {
        console.error('An owner PIN is already configured. Do not overwrite it during setup.');
    } else {
        console.error(error.message);
    }
    process.exitCode = 1;
}
