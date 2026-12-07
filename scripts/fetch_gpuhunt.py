#!/usr/bin/env python3
"""Fetch multi-cloud GPU on-demand and spot pricing via gpuhunt with strict timeout and fallback seed."""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import logging
import socket
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Hard socket timeout for every underlying HTTP/TLS request inside gpuhunt
socket.setdefaulttimeout(12.0)
logging.getLogger("gpuhunt").setLevel(logging.ERROR)

TARGET_GPU_RAW_NAMES = [
    "RTX4090",
    "RTX3090",
    "L40S",
    "A100",
    "H100",
    "H200",
    "A6000",
    "RTXA6000",
]

OFFLINE_PROVIDERS = ["lambdalabs", "nebius", "verda", "aws", "gcp", "azure", "oci"]

PROVIDER_META: dict[str, dict[str, str]] = {
    "runpod": {"name": "RunPod", "url": "https://www.runpod.io/console/gpu-cloud"},
    "vastai": {"name": "Vast.ai", "url": "https://cloud.vast.ai/"},
    "lambdalabs": {"name": "Lambda", "url": "https://lambdalabs.com/service/gpu-cloud"},
    "vultr": {"name": "Vultr", "url": "https://www.vultr.com/products/cloud-gpu/"},
    "hetzner": {"name": "Hetzner", "url": "https://www.hetzner.com/dedicated-rootserver/matrix-gpu/"},
    "tensordock": {"name": "TensorDock", "url": "https://marketplace.tensordock.com/"},
    "digitalocean": {"name": "DigitalOcean", "url": "https://www.digitalocean.com/products/gpu-droplets"},
    "nebius": {"name": "Nebius", "url": "https://nebius.com/prices"},
    "verda": {"name": "Verda (DataCrunch)", "url": "https://datacrunch.io/products"},
    "aws": {"name": "AWS", "url": "https://aws.amazon.com/ec2/instance-types/#Accelerated_Computing"},
    "gcp": {"name": "Google Cloud", "url": "https://cloud.google.com/compute/gpus-pricing"},
    "azure": {"name": "Azure", "url": "https://azure.microsoft.com/en-us/pricing/details/virtual-machines/linux/"},
    "oci": {"name": "Oracle Cloud", "url": "https://www.oracle.com/cloud/compute/gpu/"},
    "crusoe": {"name": "Crusoe", "url": "https://www.crusoe.ai/cloud/pricing"},
}

# Transparent offline fallback seed for providers that require API keys, are not in gpuhunt
# (e.g., TensorDock, Hetzner), or time out during live queries.
# Prices reflect publicly listed reference rates and are explicitly tagged `dataSource: "fallback_seed"`.
FALLBACK_SEED_OFFERS: list[dict[str, Any]] = [
    {"gpuModel": "RTX 4090", "vramGb": 24, "provider": "vastai", "pricingType": "spot", "hourlyPriceUsd": 0.24, "region": "Global", "vcpus": 8, "ramGb": 32, "instanceName": "1x RTX 4090 (Interruptible)"},
    {"gpuModel": "RTX 4090", "vramGb": 24, "provider": "vastai", "pricingType": "on-demand", "hourlyPriceUsd": 0.34, "region": "Global", "vcpus": 8, "ramGb": 32, "instanceName": "1x RTX 4090"},
    {"gpuModel": "RTX 4090", "vramGb": 24, "provider": "runpod", "pricingType": "on-demand", "hourlyPriceUsd": 0.44, "region": "US/EU", "vcpus": 8, "ramGb": 31, "instanceName": "1x RTX 4090 Community"},
    {"gpuModel": "RTX 4090", "vramGb": 24, "provider": "runpod", "pricingType": "spot", "hourlyPriceUsd": 0.31, "region": "US/EU", "vcpus": 8, "ramGb": 31, "instanceName": "1x RTX 4090 Spot"},
    {"gpuModel": "RTX 4090", "vramGb": 24, "provider": "tensordock", "pricingType": "on-demand", "hourlyPriceUsd": 0.38, "region": "US/EU", "vcpus": 8, "ramGb": 32, "instanceName": "1x RTX 4090"},
    {"gpuModel": "RTX 3090", "vramGb": 24, "provider": "vastai", "pricingType": "spot", "hourlyPriceUsd": 0.13, "region": "Global", "vcpus": 8, "ramGb": 32, "instanceName": "1x RTX 3090 (Interruptible)"},
    {"gpuModel": "RTX 3090", "vramGb": 24, "provider": "vastai", "pricingType": "on-demand", "hourlyPriceUsd": 0.19, "region": "Global", "vcpus": 8, "ramGb": 32, "instanceName": "1x RTX 3090"},
    {"gpuModel": "RTX 3090", "vramGb": 24, "provider": "tensordock", "pricingType": "on-demand", "hourlyPriceUsd": 0.22, "region": "US/EU", "vcpus": 8, "ramGb": 32, "instanceName": "1x RTX 3090"},
    {"gpuModel": "RTX 3090", "vramGb": 24, "provider": "runpod", "pricingType": "on-demand", "hourlyPriceUsd": 0.26, "region": "US/EU", "vcpus": 8, "ramGb": 24, "instanceName": "1x RTX 3090"},
    {"gpuModel": "RTX 4000 Ada", "vramGb": 20, "provider": "hetzner", "pricingType": "on-demand", "hourlyPriceUsd": 0.29, "region": "eu-central", "vcpus": 12, "ramGb": 64, "instanceName": "GEX44 (Monthly Amortized)"},
    {"gpuModel": "L40S", "vramGb": 48, "provider": "runpod", "pricingType": "on-demand", "hourlyPriceUsd": 0.86, "region": "US/EU", "vcpus": 12, "ramGb": 62, "instanceName": "1x L40S"},
    {"gpuModel": "L40S", "vramGb": 48, "provider": "tensordock", "pricingType": "on-demand", "hourlyPriceUsd": 0.79, "region": "US", "vcpus": 12, "ramGb": 64, "instanceName": "1x L40S"},
    {"gpuModel": "L40S", "vramGb": 48, "provider": "vultr", "pricingType": "on-demand", "hourlyPriceUsd": 1.67, "region": "us-east", "vcpus": 8, "ramGb": 60, "instanceName": "vcg-l40s-1"},
    {"gpuModel": "A100 40GB", "vramGb": 40, "provider": "lambdalabs", "pricingType": "on-demand", "hourlyPriceUsd": 1.29, "region": "us-west", "vcpus": 30, "ramGb": 200, "instanceName": "gpu_1x_a100"},
    {"gpuModel": "A100 40GB", "vramGb": 40, "provider": "vastai", "pricingType": "spot", "hourlyPriceUsd": 0.75, "region": "Global", "vcpus": 16, "ramGb": 64, "instanceName": "1x A100 PCIe 40GB"},
    {"gpuModel": "A100 80GB", "vramGb": 80, "provider": "runpod", "pricingType": "on-demand", "hourlyPriceUsd": 1.64, "region": "US/EU", "vcpus": 16, "ramGb": 80, "instanceName": "1x A100 PCIe 80GB"},
    {"gpuModel": "A100 80GB", "vramGb": 80, "provider": "runpod", "pricingType": "spot", "hourlyPriceUsd": 1.19, "region": "US/EU", "vcpus": 16, "ramGb": 80, "instanceName": "1x A100 80GB Spot"},
    {"gpuModel": "A100 80GB", "vramGb": 80, "provider": "lambdalabs", "pricingType": "on-demand", "hourlyPriceUsd": 1.79, "region": "us-east", "vcpus": 30, "ramGb": 200, "instanceName": "gpu_1x_a100_sxm4"},
    {"gpuModel": "H100 80GB", "vramGb": 80, "provider": "runpod", "pricingType": "on-demand", "hourlyPriceUsd": 2.69, "region": "US/EU", "vcpus": 20, "ramGb": 80, "instanceName": "1x H100 PCIe"},
    {"gpuModel": "H100 80GB", "vramGb": 80, "provider": "digitalocean", "pricingType": "on-demand", "hourlyPriceUsd": 3.39, "region": "nyc2", "vcpus": 20, "ramGb": 240, "instanceName": "gpu-h100x1-80gb"},
    {"gpuModel": "H200 141GB", "vramGb": 141, "provider": "runpod", "pricingType": "on-demand", "hourlyPriceUsd": 3.59, "region": "US/EU", "vcpus": 24, "ramGb": 180, "instanceName": "1x H200 SXM"},
]


def normalize_gpu_label(gpu_name: str | None, gpu_memory: float | None) -> tuple[str, int] | None:
    if not gpu_name:
        return None
    raw = gpu_name.upper().replace(" ", "").replace("-", "")
    mem = int(round(gpu_memory or 0))

    if "4090" in raw:
        # Exclude modded 48GB consumer cards so RTX 4090 consistently represents standard 24GB
        if mem > 28:
            return None
        return ("RTX 4090", 24)
    if "3090" in raw:
        if mem > 28:
            return None
        return ("RTX 3090", 24)
    if raw == "L40S":
        return ("L40S", mem or 48)
    if "A6000" in raw:
        return ("RTX A6000", mem or 48)
    if raw == "A100":
        if mem >= 64:
            return ("A100 80GB", 80)
        return ("A100 40GB", 40)
    if raw.startswith("H100"):
        return ("H100 80GB", mem if mem >= 80 else 80)
    if raw.startswith("H200"):
        return ("H200 141GB", mem if mem >= 120 else 141)
    return None


def convert_catalog_items(items: list[Any]) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    for item in items:
        if not item.price or item.price <= 0 or not item.gpu_count:
            continue
        gpu_info = normalize_gpu_label(item.gpu_name, item.gpu_memory)
        if not gpu_info:
            continue
        gpu_model, vram_gb = gpu_info
        per_gpu_price = round(float(item.price) / int(item.gpu_count), 4)
        # Filter obvious outlier / misconfigured listings (e.g. $0.01/hr test nodes)
        if per_gpu_price < 0.08:
            continue
        normalized.append(
            {
                "gpuModel": gpu_model,
                "vramGb": vram_gb,
                "provider": str(item.provider),
                "pricingType": "spot" if bool(item.spot) else "on-demand",
                "hourlyPriceUsd": round(per_gpu_price, 2),
                "rawUnitPrice": per_gpu_price,
                "gpuCountSource": int(item.gpu_count),
                "region": str(item.location or "global"),
                "vcpus": max(1, int(round((item.cpu or 8) / int(item.gpu_count)))),
                "ramGb": max(8, int(round((item.memory or 32) / int(item.gpu_count)))),
                "instanceName": (
                    f"{item.instance_name}"
                    if int(item.gpu_count) == 1
                    else f"{item.instance_name} (per-GPU from {item.gpu_count}x)"
                ),
                "dataSource": "gpuhunt_live",
            }
        )
    return normalized


def fetch_offline_catalog() -> tuple[list[dict[str, Any]], str | None]:
    try:
        import gpuhunt

        cat = gpuhunt.Catalog(balance_resources=False, auto_reload=False)
        cat.load()
        items = cat.query(
            provider=OFFLINE_PROVIDERS,
            gpu_name=TARGET_GPU_RAW_NAMES,
            min_gpu_count=1,
            max_gpu_count=8,
        )
        return (convert_catalog_items(items), None)
    except Exception as exc:  # noqa: BLE001
        return ([], f"{type(exc).__name__}: {str(exc)[:180]}")


def fetch_online_provider(provider_name: str) -> tuple[str, list[dict[str, Any]], str | None]:
    try:
        import gpuhunt

        cat = gpuhunt.Catalog(balance_resources=False, auto_reload=False)
        if provider_name == "vastai":
            from gpuhunt.providers.vastai import VastAIProvider

            cat.add_provider(VastAIProvider())
        elif provider_name == "vultr":
            from gpuhunt.providers.vultr import VultrProvider

            cat.add_provider(VultrProvider())
        else:
            return (provider_name, [], "Provider requires API credentials for live query")

        items = cat.query(
            provider=provider_name,
            gpu_name=TARGET_GPU_RAW_NAMES,
            min_gpu_count=1,
            max_gpu_count=4,
        )
        return (provider_name, convert_catalog_items(items), None)
    except Exception as exc:  # noqa: BLE001
        return (provider_name, [], f"{type(exc).__name__}: {str(exc)[:180]}")


def make_offer_record(raw: dict[str, Any]) -> dict[str, Any]:
    provider = raw["provider"]
    pmeta = PROVIDER_META.get(provider, {"name": provider.upper(), "url": ""})
    hourly = round(float(raw["hourlyPriceUsd"]), 2)
    monthly = round(hourly * 730, 2)
    gpu_slug = raw["gpuModel"].lower().replace(" ", "-")
    return {
        "id": f"{provider}-{gpu_slug}-{raw['pricingType']}",
        "gpuModel": raw["gpuModel"],
        "vramGb": int(raw["vramGb"]),
        "provider": provider,
        "providerName": pmeta["name"],
        "pricingType": raw["pricingType"],
        "hourlyPriceUsd": hourly,
        "monthlyPriceUsd": monthly,
        "region": raw.get("region", "global"),
        "vcpus": int(raw.get("vcpus", 8)),
        "ramGb": int(raw.get("ramGb", 32)),
        "instanceName": str(raw.get("instanceName", raw["gpuModel"])),
        "dataSource": raw["dataSource"],
        "providerUrl": pmeta["url"],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch GPU pricing via gpuhunt")
    parser.add_argument(
        "--output",
        default="data/snapshots/gpu-pricing.json",
        help="Output snapshot JSON path",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=22.0,
        help="Overall fetch timeout in seconds",
    )
    args = parser.parse_args()

    started = time.monotonic()
    live_succeeded: set[str] = set()
    live_failed: dict[str, str] = {
        "runpod": "Requires RUNPOD_API_KEY in gpuhunt online provider; supplemented via fallback_seed",
        "digitalocean": "Requires DIGITALOCEAN_API_KEY in gpuhunt online provider; supplemented via fallback_seed",
        "tensordock": "Not bundled in gpuhunt; supplemented via fallback_seed",
        "hetzner": "Not bundled in gpuhunt; supplemented via fallback_seed",
    }
    best_by_key: dict[tuple[str, str, str], dict[str, Any]] = {}

    def ingest_records(records: list[dict[str, Any]]) -> None:
        for rec in records:
            live_succeeded.add(rec["provider"])
            key = (rec["gpuModel"], rec["provider"], rec["pricingType"])
            rec_rank = (0 if rec["gpuCountSource"] == 1 else 1, rec["rawUnitPrice"])
            existing = best_by_key.get(key)
            if existing is None or rec_rank < existing["_rank"]:
                rec["_rank"] = rec_rank
                best_by_key[key] = rec

    executor = concurrent.futures.ThreadPoolExecutor(max_workers=4)
    fut_offline = executor.submit(fetch_offline_catalog)
    fut_vastai = executor.submit(fetch_online_provider, "vastai")
    fut_vultr = executor.submit(fetch_online_provider, "vultr")

    future_labels = {
        fut_offline: "offline_s3_catalog",
        fut_vastai: "vastai",
        fut_vultr: "vultr",
    }

    try:
        done, not_done = concurrent.futures.wait(future_labels.keys(), timeout=args.timeout)
        for fut in done:
            label = future_labels[fut]
            try:
                if label == "offline_s3_catalog":
                    records, err = fut.result(timeout=1.0)
                    if err:
                        live_failed[label] = err
                    else:
                        ingest_records(records)
                else:
                    pname, records, err = fut.result(timeout=1.0)
                    if err:
                        live_failed[pname] = err
                    elif records:
                        ingest_records(records)
                    else:
                        live_failed[pname] = "Returned 0 matching target GPU offers"
            except Exception as exc:  # noqa: BLE001
                live_failed[label] = f"{type(exc).__name__}: {str(exc)[:160]}"

        for fut in not_done:
            label = future_labels[fut]
            fut.cancel()
            live_failed[label] = f"Timed out after {args.timeout}s"
    finally:
        executor.shutdown(wait=False, cancel_futures=True)

    # Mark any offline providers that returned 0 records
    for p in OFFLINE_PROVIDERS:
        if p not in live_succeeded and p not in live_failed:
            live_failed[p] = "No matching target GPU offers in latest S3 catalog"

    # Merge fallback seed entries ONLY when (gpuModel, provider, pricingType) is absent from live results
    for seed in FALLBACK_SEED_OFFERS:
        key = (seed["gpuModel"], seed["provider"], seed["pricingType"])
        if key not in best_by_key:
            seed_copy = dict(seed)
            seed_copy["dataSource"] = "fallback_seed"
            best_by_key[key] = seed_copy

    offers = [make_offer_record(v) for v in best_by_key.values()]
    offers.sort(key=lambda o: (o["hourlyPriceUsd"], o["gpuModel"], o["provider"]))

    live_count = sum(1 for o in offers if o["dataSource"] == "gpuhunt_live")
    fallback_count = sum(1 for o in offers if o["dataSource"] == "fallback_seed")

    gpu_summary: dict[str, dict[str, Any]] = {}
    for offer in offers:
        model = offer["gpuModel"]
        bucket = gpu_summary.setdefault(
            model,
            {
                "gpuModel": model,
                "vramGb": offer["vramGb"],
                "cheapestOnDemandUsd": None,
                "cheapestOnDemandProvider": None,
                "cheapestSpotUsd": None,
                "cheapestSpotProvider": None,
                "offerCount": 0,
            },
        )
        bucket["offerCount"] += 1
        if offer["pricingType"] == "on-demand":
            if bucket["cheapestOnDemandUsd"] is None or offer["hourlyPriceUsd"] < bucket["cheapestOnDemandUsd"]:
                bucket["cheapestOnDemandUsd"] = offer["hourlyPriceUsd"]
                bucket["cheapestOnDemandProvider"] = offer["providerName"]
        else:
            if bucket["cheapestSpotUsd"] is None or offer["hourlyPriceUsd"] < bucket["cheapestSpotUsd"]:
                bucket["cheapestSpotUsd"] = offer["hourlyPriceUsd"]
                bucket["cheapestSpotProvider"] = offer["providerName"]

    elapsed_s = round(time.monotonic() - started, 2)
    snapshot = {
        "meta": {
            "schemaVersion": "1.0.0",
            "fetchedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "source": "dstackai/gpuhunt",
            "elapsedSeconds": elapsed_s,
            "liveProvidersSucceeded": sorted(live_succeeded),
            "liveProvidersFailed": dict(sorted(live_failed.items())),
            "totalOffers": len(offers),
            "liveOfferCount": live_count,
            "fallbackOfferCount": fallback_count,
            "fallbackUsed": fallback_count > 0,
            "fallbackNote": (
                "Fallback seed records supplement providers requiring API keys (RunPod, DigitalOcean), "
                "outside gpuhunt (TensorDock, Hetzner), or timed-out live sources. "
                "Every offer explicitly carries dataSource: gpuhunt_live or fallback_seed."
                if fallback_count > 0
                else "100% live gpuhunt data."
            ),
        },
        "summaryByGpu": sorted(gpu_summary.values(), key=lambda x: (x["vramGb"], x["gpuModel"])),
        "offers": offers,
    }

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(
        f"[fetch_gpuhunt] Wrote {len(offers)} GPU offers ({live_count} live from {len(live_succeeded)} providers: "
        f"{', '.join(sorted(live_succeeded))}, {fallback_count} fallback seed) in {elapsed_s}s -> {out_path}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
