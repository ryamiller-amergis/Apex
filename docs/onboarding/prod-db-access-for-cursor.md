# Apex: Connect Cursor to the Production Database

Steps for working on Apex tasks from **My Work** in Cursor while connected to the production database.
Run every command in **PowerShell** from the **repo root** unless a step says otherwise.

## 1. One-time setup

1. Install Node.js 24 or later. Check: `node -v`
2. Install Azure CLI 2.80 or later. Check: `az version`
3. Install Cursor: https://cursor.com
4. Ask **Ryan Miller** or **Aneesh Reddy Edunuru** for:
   - Access to the Azure subscription `MSS-Production`
   - Rights to create and delete firewall rules on Postgres server `psql-apex-cus` (resource group `rg-apex-prd-data`)
   - Rights to read app settings on App Service `app-apex-prd` (resource group `rg-apex-prd-app`)
   - The team's shared `.env` file
   - An Apex role in the **Apex** project that shows **My Work**
5. Clone and install:
   ```powershell
   git clone https://github.com/ryamiller-amergis/Apex.git
   cd Apex
   npm install
   ```
6. Put the shared `.env` in the repo root. Never commit it.
7. Open the `Apex` folder in Cursor: **File → Open Folder**.

## 2. Find your task in Apex

1. Open https://apex.amergis.com/ and sign in with your work account.
2. Select the **Apex** project.
3. Go to **My Work**.
4. On your feature, click **View Context** to read the PRD, backlog, design artifacts and prototype.
5. Paste what you need into Cursor chat. My Work has no button that sends a task to Cursor.

## 3. Open the production database firewall (every session)

Production blocks public access. Each session, open a rule for your current IP address. Close it when you finish.

1. Sign in to Azure:
   ```powershell
   az login
   az account set --subscription MSS-Production
   ```
2. Open the firewall for your IP:
   ```powershell
   $rule = "temp-cursor-migrate-$($env:USERNAME.ToLower())"
   powershell -NoProfile -ExecutionPolicy Bypass -File .cursor/skills/prod-db-migrate/scripts/open-temp-firewall.ps1 -RuleName $rule
   ```
   Expect `FIREWALL_OPEN=ok`.
3. Load the production connection string into **this terminal only**. Do not paste it into `.env`:
   ```powershell
   . .cursor/skills/prod-db-migrate/scripts/prod-db-defaults.ps1
   $env:DATABASE_URL = Get-ApexProdDatabaseUrl
   $env:PROD_DATABASE_URL = $env:DATABASE_URL
   ```
   Expect `PROD_DATABASE_URL_SET=true`. The URL itself is never printed.
4. Check the connection with a read-only query:
   ```powershell
   node .cursor/skills/prod-db-migrate/scripts/verify-query.js "SELECT 1"
   ```

## 4. Work in Cursor

- Run database commands from the **same terminal** used in step 3. A new terminal will not have `DATABASE_URL` set.
- To check which migrations have not run on prod yet (read-only):
  ```powershell
  node .cursor/skills/prod-db-migrate/scripts/list-pending-migrations.js
  ```
- To apply migrations to prod, ask Cursor to use the `prod-db-migrate` skill. Get approval from Ryan Miller or Aneesh Reddy Edunuru first.

> ⚠️ Do not run `npm run dev` in a terminal where `DATABASE_URL` points to prod. The local app starts background jobs that can write to the production database. For normal local dev, open a new terminal, which uses the `DATABASE_URL` from `.env`.

## 5. Close the firewall (every session)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .cursor/skills/prod-db-migrate/scripts/close-temp-firewall.ps1 -RuleName $rule
Remove-Item Env:DATABASE_URL, Env:PROD_DATABASE_URL -ErrorAction SilentlyContinue
```

Expect `FIREWALL_DELETED=ok`.

## If something fails

| Error | Fix |
|---|---|
| `Azure CLI is not logged in` | `az login` |
| Wrong subscription | `az account set --subscription MSS-Production` |
| `the following arguments are required: --server-name` | Update Azure CLI to 2.80 or later |
| `Failed to fetch DATABASE_URL` | You lack read access on `app-apex-prd`. Ask Ryan Miller or Aneesh Reddy Edunuru |
| Firewall create fails with an authorization error | You lack firewall rights on `psql-apex-cus`. Ask Ryan Miller or Aneesh Reddy Edunuru |
| Connection times out after your network changes | Your IP changed. Close the rule, then open it again (step 3) |
| Command names `psql-apex-eus2` | That server was deleted. Use `psql-apex-cus` |
