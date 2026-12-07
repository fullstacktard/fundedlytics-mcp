// Make the stdio CLI executable after tsc (tsc keeps the shebang but not the mode bit).
import { chmodSync } from 'node:fs';
chmodSync(new URL('../dist/stdio.js', import.meta.url), 0o755);
