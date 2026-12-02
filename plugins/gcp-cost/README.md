# gcp-cost: Google Cloud prices and spend

Adds the `gcp-cost` command and a skill that tells Claude when to run it.
Claude can then answer two kinds of question with numbers it checked:

- **List prices:** "What does an E2 core cost per hour in us-east4?" The
  command reads the [Cloud Billing Catalog API](https://cloud.google.com/billing/docs/reference/rest/v1/services.skus/list),
  which gives Google's public list price of every SKU as JSON.
- **Spend:** "What did project X cost this month, by SKU?" The command queries
  your [Cloud Billing export](https://cloud.google.com/billing/docs/how-to/export-data-bigquery)
  in BigQuery, net of credits.

It only reads. It never changes anything in your Google Cloud account.

## Prerequisites

- [Bun](https://bun.sh), which runs the command.
- The [Google Cloud CLI](https://cloud.google.com/sdk/docs/install), which
  includes `gcloud` and `bq`, logged in with `gcloud auth login`.
- For spend: a Cloud Billing export to BigQuery (the standard usage cost
  export). Your login needs to read the export table (for example BigQuery
  Data Viewer on its dataset) and to run query jobs in the table's project
  (`bigquery.jobs.create`, for example BigQuery Job User).

## Install

```shell
/plugin install gcp-cost --marketplace lifebugz/cc-marketplace
```

The plugin asks for three settings, all optional. You can change them later
with `/plugin configure gcp-cost@lifebugz`.

| Setting              | What to enter                                                                                                                                                                          |
| :------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Billing export table | Your export table as `project.dataset.table`. Leave it empty if you only need list prices.                                                                                             |
| gcloud config folder | A gcloud config folder for another login, such as `~/.config/gcloud-work`. It becomes `CLOUDSDK_CONFIG`. Leave it empty for your default login.                                        |
| Quota project        | The ID of a project of yours with the Cloud Billing API enabled. Price lookups then count against its quota (see Limits). Leave it empty to use the quota that all gcloud users share. |

## Examples

```console
$ gcp-cost price --service 'Compute Engine' --region us-east4 --match 'E2 Instance Core'
Compute Engine (6F81-5844-456A), USD list prices, region us-east4, SKUs matching "E2 Instance Core": 5 of 33721
1960-8465-49A3  CmtCudPremium  0.00049076/h  Committed Use Discount Premium for E2 Custom Instance Core running in Virginia  [us-east4]
DBE9-C639-5D42  OnDemand  0.02579582/h  E2 Custom Instance Core running in Virginia  [us-east4]
D5C5-E209-22D3  OnDemand  0.02456745/h  E2 Instance Core running in Virginia  [us-east4]
27E5-7A31-E612  Preemptible  0.01541/h  Spot Preemptible E2 Custom Instance Core running in Virginia  [us-east4]
4E32-F036-B1D1  Preemptible  0.01466/h  Spot Preemptible E2 Instance Core running in Virginia  [us-east4]
```

```console
$ gcp-cost spend --table example-project.billing.gcp_billing_export_v1_0000 --project example-app --from 2026-11-01 --by service
Spend in example-project.billing.gcp_billing_export_v1_0000, 2026-11-01 to 2026-11-30 (US/Pacific days), project example-app, by service; the query scanned 1460824 bytes
USD total: net 10.35 = gross 12.35 + credits -2.00 over 2 services
  net  gross  credits  service
10.35  12.35    -2.00  Compute Engine
 0.00   0.00     0.00  Cloud Storage
```

Run `gcp-cost` with no arguments for every flag.

| Exit code | Meaning                                                         |
| :-------- | :-------------------------------------------------------------- |
| 0         | The answer is on stdout                                         |
| 1         | No answer: no match, the byte cap, or a gcloud, bq or API error |
| 2         | A wrong flag or setting; nothing was called                     |

## What it costs

- **Prices** call only the Catalog API, never BigQuery. Reading every SKU of a
  big service, such as Compute Engine's 33,721, takes about 10 seconds.
- **Spend** runs a BigQuery query. With on-demand pricing, BigQuery bills a
  query by the bytes it reads. Each run starts with a dry run, which BigQuery
  does not charge for. If the query would scan more than
  `--max-bytes` (1 GiB by default), the command stops before the query runs,
  and the query itself carries the same cap as `--maximum_bytes_billed`. The
  query reads only the export's partitions from `--from` on, so a short date
  range scans little.

## Limits

- macOS and Linux. Windows is not supported or tested: the command starts
  `gcloud` and `bq` directly, without a shell.
- claude.ai and Cowork don't install plugins with a top-level `bin/` folder,
  so this plugin works in Claude Code only.
- Prices are in USD.
- Without a quota project, Google counts price lookups against the quota
  project that all gcloud users share
  ([quota project](https://docs.cloud.google.com/docs/quotas/quota-project)).
  When others use that quota up, the command fails with HTTP 429 until it
  refills. To avoid this, set the quota project setting (or pass
  `--quota-project`) to a project where the Cloud Billing API is enabled and
  your login has `serviceusage.services.use` (for example the Service Usage
  Consumer role; a project owner has it). Spend queries are not affected: they
  run as jobs in the export table's project.
