/* From Uiverse.io by Nawsome - https://uiverse.io/Nawsome/terrible-dog-7
   MIT License, Copyright (c) Nawsome */
import { useId } from "react";
import styles from "./market-price-blob-loader.module.css";

export default function MarketPriceBlobLoader({ label }: { label: string }) {
  const filterId = `krishilens-market-price-goo-${useId().replace(/:/gu, "")}`;

  return (
    <div className={styles.loaderArea} role="status" aria-label={label}>
      <div
        className={styles.blobs}
        aria-hidden="true"
        style={{ filter: `url(#${filterId})` }}
      >
        <div className={styles.blobCenter} />
        <div className={styles.blob} />
        <div className={styles.blob} />
        <div className={styles.blob} />
        <div className={styles.blob} />
        <div className={styles.blob} />
        <div className={styles.blob} />
      </div>
      <svg className={styles.filterDefinition} xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <filter id={filterId}>
            <feGaussianBlur in="SourceGraphic" stdDeviation="10" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7"
              result="goo"
            />
            <feBlend in="SourceGraphic" in2="goo" />
          </filter>
        </defs>
      </svg>
    </div>
  );
}
