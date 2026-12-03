import { nativeTools, type NativeTools } from '../native-tools.js';

/** Each page of a PDF as a 200 DPI image under `<data>/pages/<id>/`: a JPEG on the device, a PNG from the tests' poppler. Done by the host's tool (`native-tools.ts`). */
export const rasterizePdf: NativeTools['rasterizePdf'] = (sourceFileId, filePath) => nativeTools().rasterizePdf(sourceFileId, filePath);
