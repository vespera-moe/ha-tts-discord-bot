declare module 'gtts' {
  export default class gTTS {
    constructor(text: string, lang?: string);
    stream(): import('node:stream').Readable;
    save(filename: string, cb: (err: Error | null) => void): void;
  }
}