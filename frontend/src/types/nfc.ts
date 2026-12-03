export interface NfcCard {
  uid: string;
  employeeId: number;
  employeeName: string;
  employeeActive: boolean;
  createdAt: string;
}

export interface NfcUnknownScan {
  uid: string;
  firstSeenAt: string;
  lastSeenAt: string;
  scanCount: number;
}

export interface NfcEmployeeOption {
  id: number;
  name: string;
  active: boolean;
}

export interface NfcOverview {
  cards: NfcCard[];
  unknown: NfcUnknownScan[];
  employees: NfcEmployeeOption[];
}

export type NfcEventResult =
  | "checkin"
  | "checkout"
  | "duplicate"
  | "unknown"
  | "inactive"
  | "test";

export interface NfcScanEvent {
  id: number;
  createdAt: string;
  uid: string;
  result: NfcEventResult | string;
  employeeId: number | null;
  employeeName: string | null;
  deviceId: string | null;
  testMode: boolean;
}

export interface NfcDevice {
  deviceId: string;
  lastSeenAt: string;
  ip: string | null;
  rssi: number | null;
  firmware: string | null;
  uptimeS: number | null;
  lastEvent: string | null;
}

export interface NfcLiveData {
  events: NfcScanEvent[];
  devices: NfcDevice[];
  testMode: boolean;
  serverTime: string;
}
