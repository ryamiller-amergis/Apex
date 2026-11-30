# Shared ACR for AI-runs, interactive, repo-read, and cursor-cloud worker images.
# Originally provisioned for load-test runner images; registry name and state address unchanged.

locals {
  shared_acr_name = coalesce(var.lt_acr_name, "acrapexlt${var.environment}")
}

resource "azurerm_container_registry" "lt" {
  name                = local.shared_acr_name
  resource_group_name = local.app_resource_group_name
  location            = local.app_service_location
  sku                 = "Basic"
  admin_enabled       = false
  tags                = merge(var.tags, { Environment = var.environment, Workload = "ai-runs" })
}

resource "azurerm_role_assignment" "lt_ci_acr_push" {
  for_each = toset(var.lt_acr_push_principal_ids)

  scope                = azurerm_container_registry.lt.id
  role_definition_name = "AcrPush"
  principal_id         = each.value
}