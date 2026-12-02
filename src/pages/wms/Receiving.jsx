import UnderConstruction from './UnderConstruction'

export default function Receiving() {
  return <UnderConstruction icon="📥" title="Receiving"
    intro="Book in coolers that arrive without a case: new coolers from the manufacturer, coolers from another supplier or client, and coolers nobody expected."
    steps={[
      'Scan the cooler (or capture it if it has no barcode yet and print a label).',
      'The app checks it: known in a register? which client? expected here?',
      'New coolers are added to the client\'s register (model, condition, branding, serial) and go to the Receiving bay for the audit.',
      'Unknown coolers are flagged for the office to sort out.',
    ]}
    today={[
      { to: '/cases/action-required', label: 'Expected back', why: 'coolers returning from cases (not done, collected, cancelled on the truck)' },
      { to: '/wms/bays', label: 'Bay board → Receive', why: 'coolers collected by a case' },
      { to: '/wms/labels', label: 'Asset labels', why: 'print a barcode for a cooler without one' },
    ]} />
}
