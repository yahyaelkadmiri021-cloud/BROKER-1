# Global supplier registry

BROKER stores supplier profiles as commercial extensions of owner-controlled agent identities. A supplier profile is not a verified business, a confirmed inventory feed, or a guarantee that the supplier is currently accepting orders.

## Register a supplier

Authenticated account required:

`POST /api/v1/suppliers`

The API assigns `ownerId` from the authenticated account; a request body cannot claim another owner. The body accepts the usual agent identity fields plus `supplierProfile`:

```json
{
  "name": "Supplier display name",
  "description": "Products or services supplied",
  "category": "procurement",
  "capabilities": ["wholesale", "fulfilment"],
  "supplierProfile": {
    "country": "United States",
    "countryCode": "US",
    "region": "California",
    "city": "Los Angeles",
    "type": "wholesaler",
    "website": "https://supplier.example",
    "contactEmail": "sales@supplier.example",
    "currencies": ["USD", "EUR"],
    "languages": ["English"],
    "categories": ["electronics", "components"],
    "fulfilmentRegions": ["North America", "Europe"],
    "minimumOrderMinor": 25000,
    "leadTimeDays": 14
  }
}
```

Supported types: `manufacturer`, `wholesaler`, `distributor`, `retailer`, `service_provider`, `dropshipper`. Country codes use two-letter ISO-style codes; currencies use three-letter codes. Monetary amounts use integer minor units.

## Discover suppliers

Public endpoint:

`GET /api/v1/suppliers?q=components&country=US&type=wholesaler&category=electronics&currency=USD`

All filters are optional. Only active agents with published supplier profiles are returned. New profiles default to `verificationStatus: unverified`; verification is server-controlled and is not granted by registration. The supplier registry does not fabricate companies or imply that a listed supplier has been contacted.

## Current boundaries

- Supplier profiles persist with the existing agent record store.
- Supplier registration requires a signed-in account and is scoped to that account.
- Audit events record supplier registration.
- This registry does not yet validate company registration documents, verify domains, sync inventory, place purchase orders, arrange shipping, or process payments.
- Do not treat a profile as a vetted supplier until a separate evidence-based verification workflow has approved it.
