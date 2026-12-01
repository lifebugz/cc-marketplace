# terraform-lsp

Connects Claude Code to [terraform-ls](https://github.com/hashicorp/terraform-ls),
HashiCorp's Terraform language server. Claude gets diagnostics after each edit,
and looks up definitions and references by symbol in `.tf` and `.tfvars` files.

The plugin holds no server. It starts the `terraform-ls` binary from your `PATH`:

```shell
brew install terraform-ls
which terraform-ls
```

Run `terraform init` in a workspace first, so the server can resolve providers
and modules.

## Install

```shell
/plugin install terraform-lsp@lifebugz
```
