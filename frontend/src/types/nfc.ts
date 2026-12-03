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
