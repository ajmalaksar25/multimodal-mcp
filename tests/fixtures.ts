// The first bytes of real files, padded so there is something after them.
const file = (head: string): Buffer =>
  Buffer.concat([Buffer.from(head, "latin1"), Buffer.alloc(32, 1)]);

export const PNG = file("\x89PNG\r\n\x1a\n");
export const JPEG = file("\xff\xd8\xff\xe0");
export const WAV = file("RIFF\x24\0\0\0WAVEfmt ");
export const MP3 = file("ID3\x04\0\0\0\0\0\0");
export const MP4 = file("\0\0\0\x20ftypisom");
export const WEBM = file("\x1a\x45\xdf\xa3");
