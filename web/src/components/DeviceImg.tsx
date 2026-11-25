import { useEffect, useState, type ImgHTMLAttributes } from 'react';
import { believablePageSize } from 'spine-core/geometry';
import { deviceObjectUrl } from '../core/client';

/** What the box of a page whose stored size cannot be a page's is drawn as until its picture is there: an A4 sheet, in millimetres. */
const SHEET = { width: 210, height: 297 };

/**
 * The size a page's place is kept with before its picture loads. A stored size that cannot be a page's (`believablePageSize`: rows kept
 * while a JPEG was measured as a PNG said 65536 by four thousand million, and sixty such boxes made a page nothing could draw) is not
 * believed: the place is a sheet's, and the picture gives its own shape when it is there.
 */
export function pagePlace(width: unknown, height: unknown): { width: number; height: number } {
  const [w, h] = [Number(width), Number(height)];
  return believablePageSize(w, h) ? { width: w, height: h } : SHEET;
}

/** An `<img>` for a picture the device holds (a page of an upload): fetched from the core, shown once it is there. */
export default function DeviceImg({ src, width, height, ...rest }: ImgHTMLAttributes<HTMLImageElement> & { src: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    deviceObjectUrl(src).then(u => { if (live) setUrl(u); }).catch(() => undefined);
    return () => { live = false; };
  }, [src]);
  // No address until the picture is here (a placeholder as a data: address would need the page's policy to allow data:).
  // eslint-disable-next-line jsx-a11y/alt-text -- the caller gives the alt text in `rest`
  return <img {...rest} {...(width !== undefined && height !== undefined ? pagePlace(width, height) : { width, height })} src={url ?? undefined} />;
}
