declare module 'piexifjs' {
  type IfdData = Record<number, unknown>;
  export interface ExifObject {
    '0th'?: IfdData;
    Exif?: IfdData;
    GPS?: IfdData;
    Interop?: IfdData;
    '1st'?: IfdData;
    thumbnail?: string | null;
  }
  const piexif: {
    load(data: string): ExifObject;
    dump(exif: ExifObject): string;
    insert(exif: string, jpeg: string): string;
    remove(jpeg: string): string;
    ImageIFD: Record<string, number>;
  };
  export default piexif;
}
