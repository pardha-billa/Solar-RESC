export type Cfg = {
  panelPerWp: number; wiringPerKw: number; acdbFixed: number;
  accessoriesPerKw: number; transportFixed: number; installPerKw: number;
  sellPerKw: number; interest: number; tenure: number; tariff: number; genPerKw: number;
};
export type Slab = { id: number; upToKw: number; price: number };

export const DEFAULT_CFG: Cfg = {
  panelPerWp: 22, wiringPerKw: 2500, acdbFixed: 6000,
  accessoriesPerKw: 1500, transportFixed: 3000, installPerKw: 4000,
  sellPerKw: 50000, interest: 12, tenure: 60, tariff: 9.5, genPerKw: 131,
};

export const DEFAULT_BUSINESS_WHATSAPP = ""; // e.g. "+919876543210" — set in Firebase Console for live updates

export const DEFAULT_SLABS: Slab[] = [
  { id: 1, upToKw: 3,  price: 18000 },
  { id: 2, upToKw: 5,  price: 25000 },
  { id: 3, upToKw: 8,  price: 35000 },
  { id: 4, upToKw: 10, price: 42000 },
  { id: 5, upToKw: 15, price: 60000 },
  { id: 6, upToKw: 20, price: 80000 },
];
