---
name: gcp-cost
description: Looks up Google Cloud (GCP) list prices and actual spend with the gcp-cost command. Use for the price of a GCP SKU, machine type, vCPU, memory, disk or storage, for comparing a price across regions, or for what a project, service or SKU cost over a period, from the user's Cloud Billing export in BigQuery.
allowed-tools: Bash(gcp-cost *)
---

# GCP cost

`gcp-cost` is a read-only command on your `PATH`. It uses the user's gcloud
login and prints a few lines of numbers:

- `gcp-cost price`: list prices from the Cloud Billing Catalog API.
- `gcp-cost spend`: what the user paid, from their Cloud Billing export in
  BigQuery.

## Settings

Copy these flags into every command exactly as written here, quotes included.
A setting the user has not filled in counts as unset.

- Both commands: `--gcloud-config '${user_config.gcloud_config_dir}'`
- `price` only: `--quota-project '${user_config.quota_project}'`
- `spend` only: `--table '${user_config.billing_export_table}'`

## List prices

```shell
gcp-cost price --service 'Compute Engine' --region us-east4 --match 'E2 Instance Core' --gcloud-config '${user_config.gcloud_config_dir}' --quota-project '${user_config.quota_project}'
```

- `--service`: a service name, such as `Compute Engine`, `Cloud Storage` or
  `BigQuery`, or a service ID.
- `--match`: words that must all appear in the SKU description, in any case.
  Use the words Google uses in SKU descriptions, such as `E2 Instance Core`,
  `E2 Instance Ram` or `Standard Storage`. Put the region in `--region`, not
  in `--match`.
- `--region`: one exact region from the SKU's region list, such as `us-east4`.
  Multi-region and global SKUs use names such as `us`, `europe` or `global`.
  When nothing matches, the error names the regions where the words do
  match: run again with one of them.
- `--limit` (default 20) caps the rows. Reading every SKU of a big service
  takes about 10 seconds.

A list price is not what the user pays. Committed use discounts, sustained use
discounts, free tiers and negotiated prices change it. For what the user
actually paid, use `spend`.

## Spend

```shell
gcp-cost spend --table '${user_config.billing_export_table}' --gcloud-config '${user_config.gcloud_config_dir}' --from 2026-11-01 --to 2026-11-30 --project my-project --by sku
```

- Days are US/Pacific. `--from` defaults to the 1st of this month and `--to`
  to today. Both days are included.
- `--by service|sku|project` groups the rows (default `service`).
  `--project <id>` and `--service <description>`, such as
  `--service 'Compute Engine'`, filter them.
- Net is gross plus credits. Credits are negative.
- The export arrives late, often by about a day, so the newest days are
  incomplete.
- Totals go by usage time, not by invoice month, so they can differ from an
  invoice.
- Each run starts with a dry run, which BigQuery does not charge for. If the
  query would scan more than
  `--max-bytes` (default 1073741824, which is 1 GiB), the command stops. Ask
  the user before you raise `--max-bytes`.

## Report

- Quote the numbers as printed, and name the source: "Cloud Billing Catalog
  API list price", or "billing export, net of credits".
- Do any arithmetic, such as a monthly cost, a sum or a difference, with a
  command (for example `bun -e` or `python3 -c`), never in your head.

## Errors

- Exit 1 means no answer, and stderr says why. Exit 2 means a wrong flag: fix
  the command.
- An auth error, such as "You do not currently have an active account
  selected": tell the user to run `gcloud auth login`. When the gcloud config
  folder setting is filled in, tell them to run
  `CLOUDSDK_CONFIG=<that folder> gcloud auth login` instead.
- "Could not start gcloud" or "Could not start bq": the user needs the Google
  Cloud CLI, which includes `bq`.
- "spend needs the billing export table": ask the user for the table, as
  `project.dataset.table`, or ask them to set it with
  `/plugin configure gcp-cost@lifebugz`.
- "HTTP 429" from the Catalog API: a quota is used up. Without a quota
  project it is the quota that all gcloud users share. Wait a minute and run
  the command once more. If it fails again, stop and tell the user; do not
  keep retrying. When the quota project setting is empty, suggest they set one
  with `/plugin configure gcp-cost@lifebugz`.
- "Cloud Billing API has not been used in project … or it is disabled": the
  quota project needs the Cloud Billing API. Tell the user to enable it in
  that project, or to clear the quota project setting.
