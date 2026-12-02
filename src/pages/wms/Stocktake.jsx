import UnderConstruction from './UnderConstruction'

export default function Stocktake() {
  return <UnderConstruction icon="📋" title="Stocktake"
    intro="Count every cooler in a warehouse, for all clients at once, and see what is missing or extra - like the MagnumScan stock take, but for every client."
    steps={[
      'Set up a stock take: choose the warehouse (and dates). The app takes a snapshot of every cooler that should be there, per client (Magnum from the COM register, Tiger / other clients from the CoolerCo register).',
      'The team scans every cooler on the floor with phones (several people at the same time, offline allowed).',
      'Live progress: scanned n of m, per client and per bay.',
      'Reconciliation report: scanned · not scanned (missing) · moved in (scanned but not in the snapshot) · moved out (in the snapshot but left the warehouse) · in the wrong warehouse.',
      'Close the stock take, export to Excel, and send the Magnum scans to COM as asset touches.',
    ]}
    today={[
      { to: '/scan', label: 'Scan / touch', why: 'scan coolers into a bay' },
      { to: '/scan/stocktake', label: 'Stock take exceptions', why: 'Magnum, from the MagnumScan stock take' },
      { to: '/audits', label: 'Asset audits', why: 'coolers at stores' },
    ]} />
}
