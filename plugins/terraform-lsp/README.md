# terraform-lsp

Connects Claude Code to [terraform-ls](https://github.com/hashicorp/terraform-ls),
HashiCorp's Terraform language server. Claude gets diagnostics after each edit,
and looks up definitions and references by symbol in `.tf` and `.tfvars` files.

The plugin holds no server. It starts the `terraform-ls` binary from your `PATH`.
The server also uses the `terraform` CLI from your `PATH`. Homebrew ships it
from HashiCorp's tap, not from its core formulae:

```shell
brew install terraform-ls
brew install hashicorp/tap/terraform
which terraform-ls terraform
```

Run `terraform init` first in each root module (each directory you run
`terraform` in), so the server can resolve providers and modules.

## Install

```shell
/plugin install terraform-lsp@lifebugz
```
