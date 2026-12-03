export interface NfcCard {
  uid: string;
  employeeId: number;
  employeeName: string;
  employeeActive: boolean;
  createdAt: string;
  /** false = kayıp/iptal */
  active: boolean;
  disabledAt: string | null;
  disabledNote: string | null;
  lastScanAt: string | null;
}

export interface NfcEnrollment {
  employeeId: number;
  employeeName: string;
  expiresAt: string;
}

export interface NotifySettings {
  absent: boolean;
  late: boolean;
  noCheckout: boolean;
  deviceOffline: boolean;
}

export interface NotifyStatus {
  configured: boolean;
  settings: NotifySettings;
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
  enrollment: NfcEnrollment | null;
}

export type NfcEventResult =
  | "checkin"
  | "checkout"
  | "duplicate"
  | "unknown"
  | "inactive"
  | "test"
  | "notime"
  | "disabled"
  | "enrolled"
  | "enroll_conflict";

export interface NfcScanEvent {
  id: number;
  createdAt: string;
  uid: string;
  result: NfcEventResult | string;
  employeeId: number | null;
  employeeName: string | null;
  deviceId: string | null;
  testMode: boolean;
  /** Okutmanın gerçek zamanı; çevrimdışı kayıtlarda sunucuya ulaştığı andan önce olabilir. */
  scannedAt: string | null;
  offline: boolean;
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
  enrollment: NfcEnrollment | null;
  serverTime: string;
}
