import sharp from 'sharp';

const input = new URL('../assets/jellydiscover.svg', import.meta.url);
const output = new URL('../assets/jellydiscover.png', import.meta.url);
await sharp(input.pathname).png().toFile(output.pathname);
console.log('Rendered assets/jellydiscover.png (1280 × 720).');
