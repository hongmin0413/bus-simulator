// Sim Worker 與主執行緒共用的緊湊二進位快照布局（單一 Transferable ArrayBuffer，免 SharedArrayBuffer）
export const MAX_CARS = 600;
export const MAX_PEDS = 300;
export const BUS_FLOATS = 16;

export const HDR_OFFSET = 0;
export const HDR_FLOATS = 16;                      // 64 B

export const CAR_OFFSET = 64;
export const CAR_FLOATS = 12;                      // 每車 12 floats: id, x, z, h, v, wx, wz, wry, elev, pitch, bank, roll
export const CAR_BYTES = MAX_CARS * CAR_FLOATS * 4; // 28,800 B

export const CAR_META_OFFSET = CAR_OFFSET + CAR_BYTES; // 28,864
export const CAR_META_STRIDE = 8;                      // Int16×8: flags, hfId, hinId, nodeId, lwHId, lane, s10, lat100
export const CAR_META_BYTES = MAX_CARS * CAR_META_STRIDE * 2; // 9,600 B

export const PED_OFFSET = CAR_META_OFFSET + CAR_META_BYTES; // 38,464
export const PED_FLOATS = 8;                                // 每人 8 floats: x, z, wx, wy, wz, cs, sn, sw
export const PED_BYTES = MAX_PEDS * PED_FLOATS * 4;         // 9,600 B

export const PED_FLAG_OFFSET = PED_OFFSET + PED_BYTES;      // 48,064
export const PED_FLAG_STRIDE = 2;                           // Uint16×2: flags, reserved
export const PED_FLAG_BYTES = MAX_PEDS * PED_FLAG_STRIDE * 2; // 1,200 B

export const SNAP_BYTES = PED_FLAG_OFFSET + PED_FLAG_BYTES; // 49,264 B (~48.1 KB)

export const KIND_TO_ID = { car: 0, taxi: 1, truck: 2, scooter: 3, bus: 4 };
export const ID_TO_KIND = ['car', 'taxi', 'truck', 'scooter', 'bus'];

export function viewSnapshot(buf) {
  return {
    hdr: new Float32Array(buf, HDR_OFFSET, HDR_FLOATS),
    cars: new Float32Array(buf, CAR_OFFSET, MAX_CARS * CAR_FLOATS),
    carMeta: new Int16Array(buf, CAR_META_OFFSET, MAX_CARS * CAR_META_STRIDE),
    peds: new Float32Array(buf, PED_OFFSET, MAX_PEDS * PED_FLOATS),
    pedFlags: new Uint16Array(buf, PED_FLAG_OFFSET, MAX_PEDS * PED_FLAG_STRIDE),
  };
}