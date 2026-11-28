import MarketPriceBlobLoader from "../components/market-price-blob-loader";

export default function Loading() {
  return (
    <main className="flex min-h-[60vh] items-center justify-center px-4 py-8">
      <MarketPriceBlobLoader label="Loading page" />
    </main>
  );
}
