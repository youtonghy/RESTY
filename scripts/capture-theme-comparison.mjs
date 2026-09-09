// Capture the real theme components and their complete, active stylesheets.
process.argv[2] = 'capture';
await import('./theme-visual-check.mjs');
