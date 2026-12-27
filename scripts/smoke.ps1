<#
  End-to-end smoke check for the v2 scaffold (dev mode + onboarding).
  - creates a throwaway SQLite DB (api/prisma/smoke.db)
  - starts API on :3101 and frontend on :3200 with DEV_MODE=true
  - verifies /api/health reports dev + sqlite drivers
  - runs the first-run onboarding through the UI form, then checks the API,
    dashboard/admin render, admin user/node CRUD + Auto setup, image CRUD + egg
    import/export, server creation settings/catalog/API/UI, the daemon-backed
    server workspace (console/files/startup/settings) in offline mode, SSR
    screens, theme metadata/images, store UI, install, logout
  - stops both processes and removes the throwaway DB

  Run from anywhere: powershell -File panel-v2/scripts/smoke.ps1
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$apiDir = Join-Path $root 'api'
$uiDir = Join-Path $root 'frontend'
$apiOrigin = 'http://127.0.0.1:3101'
$uiOrigin = 'http://127.0.0.1:3200'
$apiProc = $null
$uiProc = $null

function Invoke-Check($method, $uri, $body, $session, $contentType = 'application/json') {
  try {
    if ($null -ne $body) {
      return Invoke-WebRequest -Method $method -Uri $uri -Body $body -ContentType $contentType -WebSession $session -UseBasicParsing
    }
    return Invoke-WebRequest -Method $method -Uri $uri -WebSession $session -UseBasicParsing
  } catch {
    $response = $_.Exception.Response
    if ($null -ne $response) {
      # ErrorDetails.Message is the most reliable body source in Windows PowerShell 5.1.
      $content = $_.ErrorDetails.Message
      if (-not $content) {
        $stream = $response.GetResponseStream()
        if ($stream.CanSeek) { $stream.Position = 0 }
        $reader = New-Object System.IO.StreamReader($stream)
        $content = $reader.ReadToEnd()
      }
      return [PSCustomObject]@{ StatusCode = [int]$response.StatusCode; Content = $content; Headers = $response.Headers }
    }
    throw
  }
}

function Assert-Status($label, $response, $expected) {
  if ([int]$response.StatusCode -ne $expected) {
    throw "$label expected $expected, got $($response.StatusCode): $($response.Content)"
  }
  Write-Output "  ok  $label ($expected)"
}

try {
  Write-Output 'Preparing scratch database (dev mode)...'
  # Dev-mode contract: sqlite app data + sqlite sessions, no Redis/Postgres needed.
  $env:DEV_MODE = 'true'
  $env:NODE_ENV = 'development'
  $env:DATABASE_DRIVER = 'sqlite'
  $env:DATABASE_URL = 'file:./smoke.db'
  $env:SESSION_DRIVER = 'sqlite'
  $env:SESSION_SECRET = 'smoke-test-secret'

  Push-Location $apiDir
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue' # prisma writes progress lines to stderr
  $push = & cmd.exe /c "bun run db:push --skip-generate 2>&1"
  $pushExit = $LASTEXITCODE
  $ErrorActionPreference = $previousPreference
  Pop-Location
  if ($pushExit -ne 0) { throw "prisma db push failed: $push" }

  Write-Output 'Starting API and frontend...'
  $env:PORT = '3101'
  $env:FRONTEND_URL = $uiOrigin
  $apiProc = Start-Process -FilePath 'bun' -ArgumentList @('run', 'src/index.ts') -WorkingDirectory $apiDir -PassThru -WindowStyle Hidden

  $env:PORT = '3200'
  $env:API_BASE_URL = $apiOrigin
  $env:APP_NAME = 'Airlink'
  $uiProc = Start-Process -FilePath 'bun' -ArgumentList @('run', 'src/index.ts') -WorkingDirectory $uiDir -PassThru -WindowStyle Hidden

  $ready = $false
  for ($i = 0; $i -lt 40; $i++) {
    try {
      $health = Invoke-WebRequest -Uri "$apiOrigin/api/health" -UseBasicParsing -TimeoutSec 2
      if ($health.StatusCode -eq 200) { $ready = $true; break }
    } catch { }
    Start-Sleep -Milliseconds 400
  }
  if (-not $ready) { throw 'API did not become healthy' }
  if ($health.Content -notmatch '"mode":"dev"') { throw "Health did not report dev mode: $($health.Content)" }
  if ($health.Content -notmatch '"database":"sqlite"') { throw "Health did not report sqlite DB: $($health.Content)" }
  if ($health.Content -notmatch '"sessions":"sqlite"') { throw "Health did not report sqlite sessions: $($health.Content)" }
  Write-Output '  ok  API /api/health (dev + sqlite/sqlite)'

  # ── Fresh install state ────────────────────────────────────────────────────
  $apiSession = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $status = Invoke-Check 'GET' "$apiOrigin/api/setup/status" $null $apiSession
  Assert-Status 'API setup status (required)' $status 200
  if ($status.Content -notmatch '"required":true') { throw 'Fresh DB should require setup' }

  $suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $email = "smoke-$suffix@example.com"
  $username = "smoke$suffix"
  $password = 'SmokeTest123'

  # Public registration must be blocked until onboarding finishes.
  $registerBody = @{ email = $email; username = $username; password = $password } | ConvertTo-Json -Compress
  $blockedRegister = Invoke-Check 'POST' "$apiOrigin/api/auth/register" $registerBody $apiSession
  Assert-Status 'API register blocked before setup' $blockedRegister 409
  if ($blockedRegister.Content -notmatch 'SETUP_REQUIRED') { throw "Expected SETUP_REQUIRED from register, got: $($blockedRegister.Content)" }
  Write-Output '  ok  public registration blocked until setup'

  # ── Onboarding through the UI form ─────────────────────────────────────────
  $uiSession = New-Object Microsoft.PowerShell.Commands.WebRequestSession

  $rootPage = Invoke-Check 'GET' "$uiOrigin/" $null $uiSession
  if ($rootPage.BaseResponse.ResponseUri.AbsolutePath -ne '/setup') {
    throw "UI / should redirect to /setup on a fresh DB (ended at $($rootPage.BaseResponse.ResponseUri))"
  }
  Write-Output '  ok  UI / → /setup on fresh DB'

  $welcomePage = Invoke-Check 'GET' "$uiOrigin/setup" $null $uiSession
  Assert-Status 'UI /setup welcome step' $welcomePage 200
  if ($welcomePage.Content -notmatch 'Welcome to') { throw 'Setup welcome step did not render' }
  Write-Output '  ok  UI setup welcome step'

  $adminStep = Invoke-Check 'GET' "$uiOrigin/setup?step=admin" $null $uiSession
  Assert-Status 'UI /setup admin step' $adminStep 200
  if ($adminStep.Content -notmatch 'Create the admin account') { throw 'Setup admin step did not render' }
  Write-Output '  ok  UI setup admin step'

  $form = @{
    email = $email; username = $username; password = $password
    confirmPassword = $password; panelName = 'Smoke Airlink'; language = 'en'
  }
  $uiSetup = Invoke-Check 'POST' "$uiOrigin/setup" $form $uiSession 'application/x-www-form-urlencoded'
  if ($uiSetup.BaseResponse.ResponseUri.AbsolutePath -ne '/dashboard' -or
      $uiSetup.BaseResponse.ResponseUri.Query -notmatch 'welcome=1') {
    throw "UI setup did not reach /dashboard?welcome=1 (ended at $($uiSetup.BaseResponse.ResponseUri))"
  }
  Write-Output '  ok  UI setup form → /dashboard?welcome=1'
  if ($uiSetup.Content -notmatch 'Setup complete') { throw 'Dashboard welcome banner missing after setup' }
  Write-Output '  ok  UI dashboard welcome banner'

  # Setup must not be repeatable, and it logs the new admin in.
  $repeatBody = @{
    email = $email; username = $username; password = $password; confirmPassword = $password
  } | ConvertTo-Json -Compress
  $repeat = Invoke-Check 'POST' "$apiOrigin/api/setup/admin" $repeatBody $apiSession
  Assert-Status 'API setup cannot run twice' $repeat 409
  if ($repeat.Content -notmatch 'SETUP_ALREADY_COMPLETE') { throw 'Expected SETUP_ALREADY_COMPLETE' }

  $statusAfter = Invoke-Check 'GET' "$apiOrigin/api/setup/status" $null $apiSession
  if ($statusAfter.Content -notmatch '"required":false') { throw 'Setup status should be complete' }
  Write-Output '  ok  API setup status (complete)'

  # ── API checks with a normal login session ─────────────────────────────────
  $loginBody = @{ identifier = $email; password = $password } | ConvertTo-Json -Compress
  $login = Invoke-Check 'POST' "$apiOrigin/api/auth/login" $loginBody $apiSession
  Assert-Status 'API login after setup' $login 200
  if ($login.Content -notmatch '"isAdmin":true') { throw 'Setup admin cannot log in' }

  $me = Invoke-Check 'GET' "$apiOrigin/api/auth/me" $null $apiSession
  Assert-Status 'API /auth/me' $me 200
  if ($me.Content -notmatch $email) { throw 'Session did not resolve to the admin' }

  $servers = Invoke-Check 'GET' "$apiOrigin/api/servers" $null $apiSession
  Assert-Status 'API /servers' $servers 200
  $admin = Invoke-Check 'GET' "$apiOrigin/api/system/status" $null $apiSession
  Assert-Status 'API /system/status' $admin 200

  $uiAdmin = Invoke-Check 'GET' "$uiOrigin/admin" $null $uiSession
  Assert-Status 'UI /admin' $uiAdmin 200
  if ($uiAdmin.Content -notmatch 'Open theme settings') { throw 'Admin overview has no theme settings link' }

  # ── Admin users + nodes CRUD and SSR screens ───────────────────────────────
  $usersList = Invoke-Check 'GET' "$apiOrigin/api/users" $null $apiSession
  Assert-Status 'API /users' $usersList 200
  if ($usersList.Content -notmatch $username) { throw 'Admin user list did not include the setup account' }
  $nodesList = Invoke-Check 'GET' "$apiOrigin/api/nodes" $null $apiSession
  Assert-Status 'API /nodes' $nodesList 200

  $recordSuffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $newUserEmail = "smoke-user-$recordSuffix@example.com"
  $newUserName = "smokeu$recordSuffix"
  $createUserBody = @{
    email = $newUserEmail; username = $newUserName; password = 'SmokeTest123'
    description = 'Smoke test user'; isAdmin = $false
  } | ConvertTo-Json -Compress
  $createdUser = Invoke-Check 'POST' "$apiOrigin/api/users" $createUserBody $apiSession
  Assert-Status 'API create user' $createdUser 201
  $createdUserId = ($createdUser.Content | ConvertFrom-Json).data.id

  $updateUserBody = @{
    email = $newUserEmail; username = $newUserName; description = 'Updated smoke user'
    isAdmin = $false; password = ''; serverLimit = 2; maxMemory = 2048; maxCpu = 200; maxStorage = 20
  } | ConvertTo-Json -Compress
  $updatedUser = Invoke-Check 'PUT' "$apiOrigin/api/users/$createdUserId" $updateUserBody $apiSession
  Assert-Status 'API update user' $updatedUser 200
  if ($updatedUser.Content -notmatch '"serverLimit":2') { throw 'User limit update did not persist' }

  $adminId = ($me.Content | ConvertFrom-Json).user.id
  $selfDelete = Invoke-Check 'DELETE' "$apiOrigin/api/users/$adminId" $null $apiSession
  Assert-Status 'API self-delete guard' $selfDelete 409
  if ($selfDelete.Content -notmatch 'CANNOT_DELETE_SELF') { throw 'Expected CANNOT_DELETE_SELF' }

  $deleteUser = Invoke-Check 'DELETE' "$apiOrigin/api/users/$createdUserId" $null $apiSession
  Assert-Status 'API delete user' $deleteUser 200

  $nodeName = "smoke-node-$recordSuffix"
  $nodeFields = @{
    name = $nodeName; address = '127.0.0.1'; ram = 1; cpu = 1; disk = 1; port = 3099
  }
  $createNodeBody = $nodeFields | ConvertTo-Json -Compress
  $createdNode = Invoke-Check 'POST' "$apiOrigin/api/nodes" $createNodeBody $apiSession
  Assert-Status 'API create node' $createdNode 201
  $createdNodeData = ($createdNode.Content | ConvertFrom-Json).data
  $createdNodeId = $createdNodeData.id
  $createdNodeKey = $createdNodeData.key
  if ($createdNodeKey -notmatch '^[a-f0-9]{64}$') {
    throw 'Node creation did not return the one-time daemon key'
  }
  $nodesWithKey = Invoke-Check 'GET' "$apiOrigin/api/nodes" $null $apiSession
  if ($nodesWithKey.Content -match $createdNodeKey) {
    throw 'GET /api/nodes leaked the daemon key'
  }

  $updateNodeBody = @{
    name = $nodeName; address = '127.0.0.1'; ram = 2; cpu = 2; disk = 3; port = 3099
    allocatedPorts = @(25565, 25570)
  } | ConvertTo-Json -Compress
  $updatedNode = Invoke-Check 'PUT' "$apiOrigin/api/nodes/$createdNodeId" $updateNodeBody $apiSession
  Assert-Status 'API update node' $updatedNode 200
  if ($updatedNode.Content -notmatch '"allocatedPorts":\[25565,25570\]') {
    throw 'Node allocated ports did not persist'
  }

  $deleteNode = Invoke-Check 'DELETE' "$apiOrigin/api/nodes/$createdNodeId" $null $apiSession
  Assert-Status 'API delete node' $deleteNode 200

  $uiUsers = Invoke-Check 'GET' "$uiOrigin/admin/users" $null $uiSession
  Assert-Status 'UI /admin/users' $uiUsers 200
  if ($uiUsers.Content -notmatch 'All users' -or $uiUsers.Content -notmatch 'Create user' -or
      $uiUsers.Content -notmatch 'Total users') {
    throw 'Admin users screen did not render the classic table and stats'
  }
  $uiUserForm = Invoke-Check 'GET' "$uiOrigin/admin/users/create" $null $uiSession
  Assert-Status 'UI /admin/users/create' $uiUserForm 200
  if ($uiUserForm.Content -notmatch 'Admin access') { throw 'User create form is missing the admin toggle' }

  $uiNodes = Invoke-Check 'GET' "$uiOrigin/admin/nodes" $null $uiSession
  Assert-Status 'UI /admin/nodes' $uiNodes 200
  if ($uiNodes.Content -notmatch 'All nodes' -or $uiNodes.Content -notmatch 'Create node' -or
      $uiNodes.Content -notmatch 'href="/admin/nodes"') {
    throw 'Admin nodes screen or sidebar link did not render'
  }
  $uiNodeForm = Invoke-Check 'GET' "$uiOrigin/admin/nodes/create" $null $uiSession
  Assert-Status 'UI /admin/nodes/create' $uiNodeForm 200
  if ($uiNodeForm.Content -notmatch 'Daemon port') { throw 'Node create form is missing connection fields' }

  $uiNodeName = "smoke-ui-node-$recordSuffix"
  $uiNodeCreate = Invoke-Check 'POST' "$uiOrigin/admin/nodes/create" @{
    name = $uiNodeName; address = '127.0.0.1'; ram = 1; cpu = 1; disk = 1; port = 3098
  } $uiSession 'application/x-www-form-urlencoded'
  Assert-Status 'UI create node with setup command' $uiNodeCreate 200
  $uiKeyMatch = [regex]::Match($uiNodeCreate.Content, 'AIRLINK_KEY = &quot;([a-f0-9]{64})&quot;')
  if (-not $uiKeyMatch.Success) { throw 'UI create response is missing the install command with the daemon key' }
  $uiNodeKey = $uiKeyMatch.Groups[1].Value
  if ($uiNodeCreate.Content -notmatch 'node-setup-card' -or
      $uiNodeCreate.Content -notmatch 'Linux / macOS' -or
      $uiNodeCreate.Content -notmatch 'Windows' -or
      $uiNodeCreate.Content -notmatch 'Copy command' -or
      $uiNodeCreate.Content -notmatch '/install/daemon\.ps1') {
    throw 'Node setup card is missing platform tabs, install commands or Copy buttons'
  }
  $cacheControl = [string]$uiNodeCreate.Headers['Cache-Control']
  if ($cacheControl -notmatch 'no-store') { throw 'One-time key response must be Cache-Control: no-store' }
  $uiNodeUri = ''
  if ($uiNodeCreate.PSObject.Properties['ResponseUri'] -and $uiNodeCreate.ResponseUri) {
    $uiNodeUri = [string]$uiNodeCreate.ResponseUri.AbsoluteUri
  } elseif ($uiNodeCreate.PSObject.Properties['BaseResponse'] -and $uiNodeCreate.BaseResponse -and $uiNodeCreate.BaseResponse.ResponseUri) {
    $uiNodeUri = [string]$uiNodeCreate.BaseResponse.ResponseUri.AbsoluteUri
  }
  if ($uiNodeUri -match 'key=' -or ($uiNodeUri -and $uiNodeUri -match $uiNodeKey)) {
    throw 'Node create must not put the daemon key in a query string'
  }
  $nodesAfterUi = Invoke-Check 'GET' "$apiOrigin/api/nodes" $null $apiSession
  Assert-Status 'API nodes after UI create' $nodesAfterUi 200
  if ($nodesAfterUi.Content -match $uiNodeKey) { throw 'GET /api/nodes leaked the UI-created daemon key' }
  $uiNodeId = ($nodesAfterUi.Content | ConvertFrom-Json).data |
    Where-Object { $_.name -eq $uiNodeName } | Select-Object -ExpandProperty id -First 1
  if (-not $uiNodeId) { throw 'UI-created node was not persisted' }
  $deleteUiNode = Invoke-Check 'DELETE' "$apiOrigin/api/nodes/$uiNodeId" $null $apiSession
  Assert-Status 'API delete UI-created node' $deleteUiNode 200

  # ── Admin images / eggs CRUD, import/export and SSR screens ────────────────
  $imagesList = Invoke-Check 'GET' "$apiOrigin/api/images" $null $apiSession
  Assert-Status 'API /images' $imagesList 200

  $imageName = "smoke-image-$recordSuffix"
  $createImageBody = @{
    name = $imageName; description = 'Smoke test image'; author = 'smoke'; authorName = 'Smoke Tester'
    startup = 'java -jar server.jar'; stop = 'stop'; startup_done = 'Done'
    meta = '{"version":"AL_V1"}'; dockerImages = '[{"Java 21":"eclipse-temurin:21-jdk-jammy"}]'
    info = '{"features":[]}'; scripts = '{}'; variables = '[]'; config_files = '{}'
  } | ConvertTo-Json -Compress
  $createdImage = Invoke-Check 'POST' "$apiOrigin/api/images" $createImageBody $apiSession
  Assert-Status 'API create image' $createdImage 201
  $createdImageId = ($createdImage.Content | ConvertFrom-Json).data.id

  $updateImageBody = @{
    name = $imageName; startup = 'java -jar updated.jar'; description = 'Updated smoke image'
  } | ConvertTo-Json -Compress
  $updatedImage = Invoke-Check 'PUT' "$apiOrigin/api/images/$createdImageId" $updateImageBody $apiSession
  Assert-Status 'API update image' $updatedImage 200
  if ($updatedImage.Content -notmatch 'Updated smoke image' -or
      $updatedImage.Content -notmatch 'Smoke Tester') {
    throw 'Image update did not persist or lost its author name'
  }

  $eggName = "smoke-egg-$recordSuffix"
  $egg = @{
    meta = @{ version = 'PTDL_v2' }
    name = $eggName; description = 'Imported smoke egg'; author = 'smoke'
    startup = 'java -jar imported.jar'
    config = @{
      files = @{ 'server.properties' = 'motd=Airlink' }
      startup = @{ done = 'Done' }; stop = 'stop'
    }
    docker_images = @{ 'Java 21' = 'eclipse-temurin:21-jdk-jammy' }
    variables = @()
    scripts = @{ installation = @{ script = 'echo hello'; container = 'alpine:3.18'; entrypoint = 'bash' } }
  }
  $eggJson = $egg | ConvertTo-Json -Depth 10 -Compress
  $importImageBody = @{ json = $eggJson } | ConvertTo-Json -Compress
  $importedImage = Invoke-Check 'POST' "$apiOrigin/api/images/import" $importImageBody $apiSession
  Assert-Status 'API import egg' $importedImage 201
  $importedImageId = ($importedImage.Content | ConvertFrom-Json).data.id

  $exportedImage = Invoke-Check 'GET' "$apiOrigin/api/images/$importedImageId/export" $null $apiSession
  Assert-Status 'API export egg' $exportedImage 200
  if ($exportedImage.Content -notmatch 'PTDL_v2' -or
      $exportedImage.Content -notmatch 'docker_images') {
    throw 'Egg export did not use the Pterodactyl shape'
  }

  $uiImages = Invoke-Check 'GET' "$uiOrigin/admin/images" $null $uiSession
  Assert-Status 'UI /admin/images' $uiImages 200
  if ($uiImages.Content -notmatch 'All images' -or $uiImages.Content -notmatch 'Import JSON' -or
      $uiImages.Content -notmatch 'href="/admin/images/create"' -or
      $uiImages.Content -notmatch 'href="/admin/images"' -or
      $uiImages.Content -notmatch 'href="/admin/images/store"') {
    throw 'Admin images screen, store tab or sidebar link did not render'
  }
  $uiImageForm = Invoke-Check 'GET' "$uiOrigin/admin/images/create" $null $uiSession
  Assert-Status 'UI /admin/images/create' $uiImageForm 200
  if ($uiImageForm.Content -notmatch 'Startup command' -or
      $uiImageForm.Content -notmatch 'Docker image JSON') {
    throw 'Image create form is missing the classic editor sections'
  }
  $uiImageEdit = Invoke-Check 'GET' "$uiOrigin/admin/images/$createdImageId/edit" $null $uiSession
  Assert-Status 'UI /admin/images/:id/edit' $uiImageEdit 200
  if ($uiImageEdit.Content -notmatch 'Variables JSON' -or $uiImageEdit.Content -notmatch 'Save changes') {
    throw 'Image edit form did not render the saved template'
  }
  $uiImageImport = Invoke-Check 'GET' "$uiOrigin/admin/images/import" $null $uiSession
  Assert-Status 'UI /admin/images/import' $uiImageImport 200
  if ($uiImageImport.Content -notmatch 'Egg JSON') { throw 'Image import form did not render' }

  # Third-party image store: pinned catalog, detail dialogs and install action.
  $storeCatalog = Invoke-Check 'GET' "$uiOrigin/images/community-images.json" $null $uiSession
  Assert-Status 'UI community image catalog' $storeCatalog 200
  if ($storeCatalog.Content -notmatch '"minecraft-paper"' -or $storeCatalog.Content -notmatch '"egg"') {
    throw 'Community image catalog is missing pinned eggs'
  }
  $uiImageStore = Invoke-Check 'GET' "$uiOrigin/admin/images/store" $null $uiSession
  Assert-Status 'UI /admin/images/store' $uiImageStore 200
  if ($uiImageStore.Content -notmatch 'Community store' -or
      $uiImageStore.Content -notmatch 'image-store-dialog-minecraft-paper' -or
      $uiImageStore.Content -notmatch 'Install image' -or
      $uiImageStore.Content -notmatch 'href="/admin/images"') {
    throw 'Community image store did not render cards, dialogs or install actions'
  }
  $storeInstall = Invoke-Check 'POST' "$uiOrigin/admin/images/store/install" @{ name = 'Paper' } $uiSession 'application/x-www-form-urlencoded'
  Assert-Status 'UI install community image' $storeInstall 200
  if ($storeInstall.BaseResponse.ResponseUri.AbsolutePath -ne '/admin/images' -or
      $storeInstall.Content -notmatch 'Paper installed') {
    throw "Community image install did not return to the image list ($($storeInstall.BaseResponse.ResponseUri))"
  }
  $imagesAfterStore = Invoke-Check 'GET' "$apiOrigin/api/images" $null $apiSession
  $paperImage = ($imagesAfterStore.Content | ConvertFrom-Json).data | Where-Object { $_.name -eq 'Paper' } | Select-Object -First 1
  if ($null -eq $paperImage) { throw 'Installed community image was not added to the image list' }
  $deleteStoreImage = Invoke-Check 'DELETE' "$apiOrigin/api/images/$($paperImage.id)" $null $apiSession
  Assert-Status 'API delete installed community image' $deleteStoreImage 200

  # ── Server creation (DB-only; daemon provisioning is phase 5) ───────────────
  $creationDefaults = Invoke-Check 'GET' "$apiOrigin/api/settings/server-creation" $null $apiSession
  Assert-Status 'API server creation defaults' $creationDefaults 200
  if ($creationDefaults.Content -notmatch '"allowUserCreateServer":false') {
    throw 'Server creation should be disabled for users by default'
  }

  $serverNodeName = "smoke-server-node-$recordSuffix"
  $serverNodeFields = @{
    name = $serverNodeName; address = '127.0.0.1'; ram = 4; cpu = 4; disk = 10; port = 3098
  }
  $serverNode = Invoke-Check 'POST' "$apiOrigin/api/nodes" ($serverNodeFields | ConvertTo-Json -Compress) $apiSession
  Assert-Status 'API create node for server creation' $serverNode 201
  $serverNodeId = ($serverNode.Content | ConvertFrom-Json).data.id
  $serverNodeKey = ($serverNode.Content | ConvertFrom-Json).data.key
  if ($serverNodeKey -notmatch '^[a-f0-9]{64}$') {
    throw 'Server node creation did not return the one-time daemon key'
  }
  $serverNodeUpdateFields = @{
    name = $serverNodeName; address = '127.0.0.1'; ram = 4; cpu = 4; disk = 10; port = 3098
    allocatedPorts = @(25565, 25570)
  }
  $serverNodePorts = Invoke-Check 'PUT' "$apiOrigin/api/nodes/$serverNodeId" ($serverNodeUpdateFields | ConvertTo-Json -Compress) $apiSession
  Assert-Status 'API allocate ports for server creation' $serverNodePorts 200

  $serverImageName = "smoke-server-image-$recordSuffix"
  $serverImageFields = @{
    name = $serverImageName; description = 'Smoke server creation image'; author = 'smoke'
    authorName = 'Smoke Tester'; startup = 'java -jar server.jar'; stop = 'stop'
    startup_done = 'Done'; meta = '{"version":"AL_V1"}'
    dockerImages = '[{"Java 21":"eclipse-temurin:21-jdk-jammy"}]'
    info = '{}'; scripts = '{}'; config_files = '{}'
    variables = '[{"env_variable":"MOTD","name":"Message","description":"MotD","default_value":"Default","field_type":"text"}]'
  }
  $serverImage = Invoke-Check 'POST' "$apiOrigin/api/images" ($serverImageFields | ConvertTo-Json -Compress) $apiSession
  Assert-Status 'API create image for server creation' $serverImage 201
  $serverImageId = ($serverImage.Content | ConvertFrom-Json).data.id

  $creationEnableBody = @{
    allowUserCreateServer = $true; defaultServerLimit = 1
    defaultMaxMemory = 1024; defaultMaxCpu = 200; defaultMaxStorage = 20
  } | ConvertTo-Json -Compress
  $creationEnabled = Invoke-Check 'PUT' "$apiOrigin/api/settings/server-creation" $creationEnableBody $apiSession
  Assert-Status 'API enable server creation' $creationEnabled 200
  if ($creationEnabled.Content -notmatch '"allowUserCreateServer":true') {
    throw 'Server creation setting did not persist'
  }

  $serverUserEmail = "smoke-server-user-$recordSuffix@example.com"
  $serverUserName = "smokes$recordSuffix"
  $serverUserFields = @{
    email = $serverUserEmail; username = $serverUserName; password = 'SmokeTest123'
    description = 'Server creation smoke user'; isAdmin = $false
  }
  $serverUser = Invoke-Check 'POST' "$apiOrigin/api/users" ($serverUserFields | ConvertTo-Json -Compress) $apiSession
  Assert-Status 'API create limited user' $serverUser 201
  $serverUserId = ($serverUser.Content | ConvertFrom-Json).data.id
  $serverUserLimitFields = @{
    email = $serverUserEmail; username = $serverUserName; description = 'Server creation smoke user'
    isAdmin = $false; password = ''
    serverLimit = 1; maxMemory = 1024; maxCpu = 200; maxStorage = 20
  }
  $serverUserLimits = Invoke-Check 'PUT' "$apiOrigin/api/users/$serverUserId" ($serverUserLimitFields | ConvertTo-Json -Compress) $apiSession
  Assert-Status 'API set user server limits' $serverUserLimits 200

  $userApiSession = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $userLoginBody = @{ identifier = $serverUserEmail; password = 'SmokeTest123' } | ConvertTo-Json -Compress
  $userLogin = Invoke-Check 'POST' "$apiOrigin/api/auth/login" $userLoginBody $userApiSession
  Assert-Status 'API login as limited user' $userLogin 200
  if ($userLogin.Content -notmatch '"isAdmin":false') { throw 'Limited user login did not return a normal user' }

  $userUiSession = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $userUiLogin = Invoke-Check 'POST' "$uiOrigin/login" @{ identifier = $serverUserEmail; password = 'SmokeTest123' } $userUiSession 'application/x-www-form-urlencoded'
  if ($userUiLogin.BaseResponse.ResponseUri.AbsolutePath -ne '/dashboard') {
    throw "UI login for limited user failed (ended at $($userUiLogin.BaseResponse.ResponseUri))"
  }
  Write-Output '  ok  UI login as limited user → /dashboard'

  $userCatalog = Invoke-Check 'GET' "$apiOrigin/api/servers/catalog" $null $userApiSession
  Assert-Status 'API server catalog for user' $userCatalog 200
  if ($userCatalog.Content -notmatch '"canCreate":true' -or
      $userCatalog.Content -notmatch '"freePorts":\[25565,25570\]' -or
      $userCatalog.Content -notmatch $serverNodeName -or
      $userCatalog.Content -notmatch $serverImageName) {
    throw 'User creation catalog is missing allowed nodes, images or free ports'
  }
  if ($userCatalog.Content -match '"key"') { throw 'Server catalog leaked a node daemon key' }

  $adminCatalog = Invoke-Check 'GET' "$apiOrigin/api/servers/catalog" $null $apiSession
  Assert-Status 'API server catalog for admin' $adminCatalog 200
  if ($adminCatalog.Content -notmatch '"env":"MOTD"' -or $adminCatalog.Content -notmatch $serverUserEmail) {
    throw 'Admin catalog is missing image variables or the owner list'
  }

  $uiUserDashboard = Invoke-Check 'GET' "$uiOrigin/dashboard" $null $userUiSession
  Assert-Status 'UI dashboard with creation CTA' $uiUserDashboard 200
  if ($uiUserDashboard.Content -notmatch 'New server' -or
      $uiUserDashboard.Content -notmatch 'href="/servers"') {
    throw 'Enabled user dashboard has no New server action or Servers link'
  }

  $uiServers = Invoke-Check 'GET' "$uiOrigin/servers" $null $userUiSession
  Assert-Status 'UI /servers' $uiServers 200
  if ($uiServers.Content -notmatch 'All servers' -or
      $uiServers.Content -notmatch 'Create new server' -or
      $uiServers.Content -notmatch 'href="/servers/create"' -or
      $uiServers.Content -notmatch 'Total servers') {
    throw 'User Servers page did not render the classic list and create action'
  }

  $uiCreateForm = Invoke-Check 'GET' "$uiOrigin/servers/create" $null $userUiSession
  Assert-Status 'UI /servers/create' $uiCreateForm 200
  $uiCreateAlias = Invoke-Check 'GET' "$uiOrigin/create-server" $null $userUiSession
  Assert-Status 'UI /create-server alias' $uiCreateAlias 200
  if ($uiCreateForm.Content -notmatch 'Choose an image' -or $uiCreateForm.Content -notmatch 'Java 21') {
    throw 'User creation form did not render the catalog'
  }

  $serverForm = @{
    name = "smoke-user-server-$recordSuffix"; description = 'Created by smoke test'
    nodeId = $serverNodeId; imageId = $serverImageId; dockerImage = 'Java 21'
    Memory = 512; Cpu = 100; Storage = 5
  }
  $createdServer = Invoke-Check 'POST' "$uiOrigin/servers/create" $serverForm $userUiSession 'application/x-www-form-urlencoded'
  if ($createdServer.BaseResponse.ResponseUri.AbsolutePath -notmatch '^/server/[^/]+/?$' -or
      $createdServer.BaseResponse.ResponseUri.Query -notmatch 'created=1') {
    throw "UI server creation failed (status $($createdServer.StatusCode), uri '$($createdServer.BaseResponse.ResponseUri)', body '$($createdServer.Content)')"
  }
  if ($createdServer.Content -notmatch 'Server created') { throw 'Created-server notice is missing' }
  if ($createdServer.BaseResponse.ResponseUri.AbsolutePath -match '^/server/([^/]+)/?$') {
    $createdServerUuid = $Matches[1]
  }
  $createdServerDetail = Invoke-Check 'GET' "$apiOrigin/api/servers/$createdServerUuid" $null $userApiSession
  Assert-Status 'API read created server' $createdServerDetail 200
  $expectedOwnerPattern = '"ownerId":' + $serverUserId
  if ($createdServerDetail.Content -notmatch '25565:25565' -or
      $createdServerDetail.Content -notmatch '"Memory":512' -or
      $createdServerDetail.Content -notmatch $expectedOwnerPattern) {
    throw 'Created server did not persist the expected owner, port or resources'
  }

  $limitCatalog = Invoke-Check 'GET' "$apiOrigin/api/servers/catalog" $null $userApiSession
  Assert-Status 'API catalog after limit reached' $limitCatalog 200
  if ($limitCatalog.Content -notmatch '"SERVER_LIMIT_REACHED"') { throw 'Catalog did not report the server limit' }
  $limitCreateBody = @{
    name = 'smoke-over-limit'; nodeId = $serverNodeId; imageId = $serverImageId
    dockerImage = 'Java 21'; Memory = 512; Cpu = 100; Storage = 5
  } | ConvertTo-Json -Compress
  $limitCreate = Invoke-Check 'POST' "$apiOrigin/api/servers" $limitCreateBody $userApiSession
  Assert-Status 'API user server limit guard' $limitCreate 403
  if ($limitCreate.Content -notmatch 'SERVER_LIMIT_REACHED') { throw 'Expected SERVER_LIMIT_REACHED' }

  $invalidMemoryBody = @{
    name = 'smoke-invalid-memory'; ownerId = $serverUserId; nodeId = $serverNodeId
    imageId = $serverImageId; dockerImage = 'Java 21'
    Memory = 99999; Cpu = 100; Storage = 5
  } | ConvertTo-Json -Compress
  $invalidMemory = Invoke-Check 'POST' "$apiOrigin/api/servers" $invalidMemoryBody $apiSession
  Assert-Status 'API invalid memory guard' $invalidMemory 400
  if ($invalidMemory.Content -notmatch 'INVALID_MEMORY') { throw 'Expected INVALID_MEMORY' }

  $uiAdminCreate = Invoke-Check 'GET' "$uiOrigin/admin/servers/create" $null $uiSession
  Assert-Status 'UI /admin/servers/create' $uiAdminCreate 200
  if ($uiAdminCreate.Content -notmatch 'Owner' -or $uiAdminCreate.Content -notmatch 'Docker variant' -or
      $uiAdminCreate.Content -notmatch 'Port' -or $uiAdminCreate.Content -notmatch 'MOTD') {
    throw 'Admin server form is missing owner, variant, port or variable fields'
  }
  $uiUserForbidden = Invoke-Check 'GET' "$uiOrigin/admin/servers/create" $null $userUiSession
  Assert-Status 'UI admin create forbidden for user' $uiUserForbidden 403

  $adminServerForm = @{
    name = "smoke-admin-server-$recordSuffix"; description = 'Admin-created smoke server'
    ownerId = $serverUserId; nodeId = $serverNodeId; imageId = $serverImageId
    dockerImage = 'Java 21'; port = '25570:25570'; Memory = 512; Cpu = 100; Storage = 5
    allowStartupEdit = 'true'
    variables = '[{"env_variable":"MOTD","value":"Smoke admin"}]'
  }
  $adminCreatedServer = Invoke-Check 'POST' "$uiOrigin/admin/servers/create" $adminServerForm $uiSession 'application/x-www-form-urlencoded'
  if ($adminCreatedServer.BaseResponse.ResponseUri.AbsolutePath -notmatch '^/server/[^/]+/?$' -or
      $adminCreatedServer.BaseResponse.ResponseUri.Query -notmatch 'created=1') {
    throw "UI admin creation failed (status $($adminCreatedServer.StatusCode), uri '$($adminCreatedServer.BaseResponse.ResponseUri)', body '$($adminCreatedServer.Content)')"
  }
  if ($adminCreatedServer.BaseResponse.ResponseUri.AbsolutePath -match '^/server/([^/]+)/?$') {
    $adminCreatedUuid = $Matches[1]
  }
  $adminCreatedDetail = Invoke-Check 'GET' "$apiOrigin/api/servers/$adminCreatedUuid" $null $apiSession
  Assert-Status 'API read admin-created server' $adminCreatedDetail 200
  $expectedOwnerPattern = '"ownerId":' + $serverUserId
  if ($adminCreatedDetail.Content -notmatch '25570:25570' -or
      $adminCreatedDetail.Content -notmatch $expectedOwnerPattern) {
    throw 'Admin server did not persist the chosen owner or manual port'
  }

  $uiAdminServers = Invoke-Check 'GET' "$uiOrigin/admin/servers" $null $uiSession
  Assert-Status 'UI /admin/servers' $uiAdminServers 200
  if ($uiAdminServers.Content -notmatch 'All servers' -or
      $uiAdminServers.Content -notmatch 'Create new server' -or
      $uiAdminServers.Content -notmatch 'href="/admin/servers/create"' -or
      $uiAdminServers.Content -notmatch $serverUserName) {
    throw 'Admin Servers page did not render every server, owner and create action'
  }
  $uiUserAdminServersForbidden = Invoke-Check 'GET' "$uiOrigin/admin/servers" $null $userUiSession
  Assert-Status 'UI admin servers forbidden for user' $uiUserAdminServersForbidden 403

  # ── Daemon-backed server workspace (offline smoke) ────────────────────────
  $workspaceUuid = $adminCreatedUuid
  $workspaceApiBase = "$apiOrigin/api/servers/$workspaceUuid"
  $workspaceUiBase = "$uiOrigin/server/$workspaceUuid"

  $apiStatus = Invoke-Check 'GET' "$workspaceApiBase/status" $null $userApiSession
  Assert-Status 'API server status (offline)' $apiStatus 200
  if ($apiStatus.Content -notmatch '"reachable":false' -or
      $apiStatus.Content -notmatch '"running":false' -or
      $apiStatus.Content -notmatch '"exists":false') {
    throw 'Offline status response is missing the expected shape'
  }

  $apiStats = Invoke-Check 'GET' "$workspaceApiBase/stats" $null $userApiSession
  Assert-Status 'API server stats (offline)' $apiStats 200
  if ($apiStats.Content -notmatch '"reachable":false' -or
      $apiStats.Content -notmatch '"stats":null') {
    throw 'Offline stats response is missing the expected shape'
  }

  $apiFiles = Invoke-Check 'GET' "$workspaceApiBase/files?path=%2F" $null $userApiSession
  Assert-Status 'API server files (offline)' $apiFiles 200
  if ($apiFiles.Content -notmatch '"reachable":false' -or
      $apiFiles.Content -notmatch '"entries":\[\]') {
    throw 'Offline files response is missing the expected shape'
  }

  $apiStartup = Invoke-Check 'GET' "$workspaceApiBase/startup" $null $userApiSession
  Assert-Status 'API server startup' $apiStartup 200
  if ($apiStartup.Content -notmatch '"startCommand":"java -jar server.jar"' -or
      $apiStartup.Content -notmatch '"env":"MOTD"' -or
      $apiStartup.Content -notmatch '"value":"Smoke admin"' -or
      $apiStartup.Content -notmatch '"allowStartupEdit":true') {
    throw 'Startup response is missing the persisted command, variables or edit flag'
  }

  foreach ($response in @($apiStatus, $apiStats, $apiFiles, $apiStartup)) {
    if ($response.Content -match $createdNodeKey -or
        $response.Content -match $uiNodeKey -or
        $response.Content -match $serverNodeKey) {
      throw 'Server workspace API leaked a daemon key'
    }
  }

  $powerStart = Invoke-Check 'POST' "$workspaceApiBase/power/start" $null $userApiSession
  Assert-Status 'API power start fails safely offline' $powerStart 502
  if ($powerStart.Content -notmatch 'DAEMON_UNAVAILABLE') { throw 'Expected DAEMON_UNAVAILABLE from power start' }
  $consoleCommandBody = @{ command = 'list' } | ConvertTo-Json -Compress
  $consoleCommand = Invoke-Check 'POST' "$workspaceApiBase/console/command" $consoleCommandBody $userApiSession
  Assert-Status 'API console command fails safely offline' $consoleCommand 502
  if ($consoleCommand.Content -notmatch 'DAEMON_UNAVAILABLE') { throw 'Expected DAEMON_UNAVAILABLE from console command' }
  $mkdirBody = @{ path = '/smoke-offline-dir' } | ConvertTo-Json -Compress
  $mkdir = Invoke-Check 'POST' "$workspaceApiBase/files/mkdir" $mkdirBody $userApiSession
  Assert-Status 'API file mutation fails safely offline' $mkdir 502
  if ($mkdir.Content -notmatch 'DAEMON_UNAVAILABLE') { throw 'Expected DAEMON_UNAVAILABLE from file mutation' }

  $uiConsole = Invoke-Check 'GET' "$workspaceUiBase/" $null $userUiSession
  Assert-Status 'UI server console' $uiConsole 200
  if ($uiConsole.Content -notmatch 'server-tabs' -or
      $uiConsole.Content -notmatch 'console-output' -or
      $uiConsole.Content -notmatch 'data-power="start"' -or
      $uiConsole.Content -notmatch 'Send') {
    throw 'Console workspace is missing tabs, power actions or the command form'
  }

  $uiFiles = Invoke-Check 'GET' "$workspaceUiBase/files" $null $userUiSession
  Assert-Status 'UI server files' $uiFiles 200
  if ($uiFiles.Content -notmatch 'file-manager' -or
      $uiFiles.Content -notmatch 'file-rows' -or
      $uiFiles.Content -notmatch 'New file' -or
      $uiFiles.Content -notmatch 'New folder' -or
      $uiFiles.Content -notmatch 'Upload') {
    throw 'File manager is missing the breadcrumb, toolbar or file table'
  }

  $uiStartup = Invoke-Check 'GET' "$workspaceUiBase/startup" $null $userUiSession
  Assert-Status 'UI server startup' $uiStartup 200
  if ($uiStartup.Content -notmatch 'allowStartupEdit' -or
      $uiStartup.Content -notmatch 'MOTD' -or
      $uiStartup.Content -notmatch 'Smoke admin' -or
      $uiStartup.Content -notmatch 'java -jar server.jar') {
    throw 'Startup page is missing the persisted command or variables'
  }

  $uiSettings = Invoke-Check 'GET' "$workspaceUiBase/settings" $null $userUiSession
  Assert-Status 'UI server settings' $uiSettings 200
  $settingsAction = [regex]::Escape("/server/$workspaceUuid/settings")
  if ($uiSettings.Content -notmatch $settingsAction -or
      $uiSettings.Content -notmatch 'name="name"' -or
      $uiSettings.Content -notmatch 'name="description"') {
    throw 'Settings page is missing the save form'
  }

  $uiEditor = Invoke-Check 'GET' "$workspaceUiBase/files/edit/server.properties" $null $userUiSession
  Assert-Status 'UI server file editor' $uiEditor 200
  if ($uiEditor.Content -notmatch 'file-editor' -or
      $uiEditor.Content -notmatch 'file-save' -or
      $uiEditor.Content -notmatch 'server.properties') {
    throw 'File editor is missing the textarea or save control'
  }

  foreach ($response in @($uiConsole, $uiFiles, $uiStartup, $uiSettings, $uiEditor)) {
    if ($response.Content -match $createdNodeKey -or
        $response.Content -match $uiNodeKey -or
        $response.Content -match $serverNodeKey) {
      throw 'Server workspace HTML leaked a daemon key'
    }
  }

  $renamedName = "smoke-renamed-server-$recordSuffix"
  $settingsSave = Invoke-Check 'POST' "$workspaceUiBase/settings" @{
    name = $renamedName; description = 'Renamed by smoke test'
  } $userUiSession 'application/x-www-form-urlencoded'
  Assert-Status 'UI save server settings' $settingsSave 200
  if ([string]$settingsSave.BaseResponse.ResponseUri.AbsolutePath -ne "/server/$workspaceUuid/settings" -or
      $settingsSave.Content -notmatch 'Settings saved.') {
    throw 'Settings save did not redirect back with a success notice'
  }
  $renamedRead = Invoke-Check 'GET' "$workspaceApiBase" $null $userApiSession
  Assert-Status 'API read renamed server' $renamedRead 200
  if ($renamedRead.Content -notmatch [regex]::Escape($renamedName)) {
    throw 'Server settings did not persist the new name'
  }

  $portConflictBody = @{
    name = 'smoke-port-conflict'; ownerId = $serverUserId; nodeId = $serverNodeId
    imageId = $serverImageId; dockerImage = 'Java 21'; port = '25570:25570'
    Memory = 512; Cpu = 100; Storage = 5
  } | ConvertTo-Json -Compress
  $portConflict = Invoke-Check 'POST' "$apiOrigin/api/servers" $portConflictBody $apiSession
  Assert-Status 'API manual port conflict guard' $portConflict 409
  if ($portConflict.Content -notmatch 'PORT_UNAVAILABLE') { throw 'Expected PORT_UNAVAILABLE' }

  $creationResetBody = @{
    allowUserCreateServer = $false; defaultServerLimit = 0
    defaultMaxMemory = 512; defaultMaxCpu = 100; defaultMaxStorage = 5
  } | ConvertTo-Json -Compress
  $creationReset = Invoke-Check 'PUT' "$apiOrigin/api/settings/server-creation" $creationResetBody $apiSession
  Assert-Status 'API reset server creation settings' $creationReset 200
  $disabledCatalog = Invoke-Check 'GET' "$apiOrigin/api/servers/catalog" $null $userApiSession
  Assert-Status 'API catalog after creation disabled' $disabledCatalog 200
  if ($disabledCatalog.Content -notmatch '"SERVER_CREATION_DISABLED"') {
    throw 'Catalog did not report disabled server creation'
  }

  $deleteImportedImage = Invoke-Check 'DELETE' "$apiOrigin/api/images/$importedImageId" $null $apiSession
  Assert-Status 'API delete imported image' $deleteImportedImage 200
  $deleteImage = Invoke-Check 'DELETE' "$apiOrigin/api/images/$createdImageId" $null $apiSession
  Assert-Status 'API delete image' $deleteImage 200

  # ── Classic theming + community store ─────────────────────────────────────
  $appearance = Invoke-Check 'GET' "$apiOrigin/api/settings/appearance" $null $apiSession
  Assert-Status 'API appearance defaults' $appearance 200
  if ($appearance.Content -notmatch '"lightTheme":"default"') { throw 'Appearance did not default to default theme' }

  $themeManifest = Invoke-Check 'GET' "$uiOrigin/themes/default/theme.json" $null $uiSession
  Assert-Status 'UI static theme manifest' $themeManifest 200
  $themeInfo = Invoke-Check 'GET' "$uiOrigin/themes/default/info.json" $null $uiSession
  Assert-Status 'UI static theme info' $themeInfo 200
  if ($themeInfo.Content -notmatch '"images"') { throw 'Theme info did not contain preview images' }
  $themeCover = Invoke-Check 'GET' "$uiOrigin/themes/default/images/cover.svg" $null $uiSession
  Assert-Status 'UI static theme cover image' $themeCover 200
  if ($themeCover.Content -notmatch '<svg') { throw 'Theme cover was not served as an image' }
  $themeCss = Invoke-Check 'GET' "$uiOrigin/themes/solarized-light/theme.css" $null $uiSession
  Assert-Status 'UI static theme CSS' $themeCss 200
  if ($themeCss.Content -notmatch '--theme-bg') { throw 'Solarized CSS did not use the --theme-* contract' }

  $appearanceBody = @{ lightTheme = 'solarized-light'; darkTheme = 'solarized-dark' } | ConvertTo-Json -Compress
  $appearanceUpdate = Invoke-Check 'PUT' "$apiOrigin/api/settings/appearance" $appearanceBody $apiSession
  Assert-Status 'API appearance update (admin)' $appearanceUpdate 200
  if ($appearanceUpdate.Content -notmatch '"lightTheme":"solarized-light"') { throw 'Appearance update did not persist' }

  $uiThemes = Invoke-Check 'GET' "$uiOrigin/admin/settings/themes" $null $uiSession
  Assert-Status 'UI /admin/settings/themes' $uiThemes 200
  if ($uiThemes.Content -notmatch 'light-theme-css' -or $uiThemes.Content -notmatch 'dark-theme-css') {
    throw 'Active theme CSS links are missing from the document head'
  }
  if ($uiThemes.Content -notmatch '/v2\.css\?v=') {
    throw 'Versioned v2.css link is missing (stale CSS can cause header overlap)'
  }
  if ($uiThemes.Content -notmatch 'Community themes' -or $uiThemes.Content -notmatch 'Midnight') {
    throw 'Community store did not render the seed theme'
  }
  if ($uiThemes.Content -notmatch 'View more' -or $uiThemes.Content -notmatch 'theme-tile') {
    throw 'Theme store cards or View more link are missing'
  }
  if ($uiThemes.Content -match 'Active themes' -or $uiThemes.Content -match 'Store source' -or
      $uiThemes.Content -match 'Install from a URL') {
    throw 'Removed theme settings sections are still rendered'
  }
  if ($uiThemes.Content -notmatch 'Use for light' -or $uiThemes.Content -notmatch 'Use for dark') {
    throw 'Installed theme popup selection actions are missing'
  }
  if ($uiThemes.Content -notmatch 'theme-dialog-hero' -or $uiThemes.Content -notmatch 'data-hero-src' -or
      $uiThemes.Content -notmatch 'data-preview-step' -or $uiThemes.Content -notmatch 'theme-preview-dot') {
    throw 'Theme popup carousel arrows, dots or thumbnails are missing'
  }
  if ($uiThemes.Content -notmatch 'theme-card-check') {
    throw 'Active theme check mark is missing from the cards'
  }
  if ($uiThemes.Content -notmatch 'community-dialog-midnight') {
    throw 'Community theme detail dialog is missing'
  }

  $installForm = 'action=install&themeId=midnight'
  $install = Invoke-Check 'POST' "$uiOrigin/admin/settings/themes" $installForm $uiSession 'application/x-www-form-urlencoded'
  Assert-Status 'UI install community theme' $install 200
  if ($install.Content -notmatch 'installed') { throw 'Install did not report success' }
  $installedManifest = Invoke-Check 'GET' "$uiOrigin/themes/installed/midnight/theme.json" $null $uiSession
  Assert-Status 'UI static installed theme manifest' $installedManifest 200
  $installedInfo = Invoke-Check 'GET' "$uiOrigin/themes/installed/midnight/info.json" $null $uiSession
  Assert-Status 'UI static installed theme info' $installedInfo 200
  $installedCover = Invoke-Check 'GET' "$uiOrigin/themes/installed/midnight/images/cover.svg" $null $uiSession
  Assert-Status 'UI static installed theme cover image' $installedCover 200

  $uninstallForm = 'action=uninstall&themeId=midnight'
  $uninstall = Invoke-Check 'POST' "$uiOrigin/admin/settings/themes" $uninstallForm $uiSession 'application/x-www-form-urlencoded'
  Assert-Status 'UI uninstall community theme' $uninstall 200
  $installedAfter = Invoke-Check 'GET' "$uiOrigin/themes/installed/midnight/theme.json" $null $uiSession
  Assert-Status 'UI installed theme removed' $installedAfter 404
  $installedCoverAfter = Invoke-Check 'GET' "$uiOrigin/themes/installed/midnight/images/cover.svg" $null $uiSession
  Assert-Status 'UI installed theme images removed' $installedCoverAfter 404

  $resetBody = @{ theme = 'default'; lightTheme = 'default'; darkTheme = 'default' } | ConvertTo-Json -Compress
  $reset = Invoke-Check 'PUT' "$apiOrigin/api/settings/appearance" $resetBody $apiSession
  Assert-Status 'API appearance reset' $reset 200

  $logout = Invoke-Check 'POST' "$apiOrigin/api/auth/logout" '{}' $apiSession
  Assert-Status 'API logout' $logout 200

  Write-Output 'SMOKE PASS'
} finally {
  if ($null -ne $apiProc) { Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue }
  if ($null -ne $uiProc) { Stop-Process -Id $uiProc.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item (Join-Path $apiDir 'prisma\smoke.db') -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $apiDir 'prisma\smoke.db-journal') -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $uiDir 'public\themes\installed\midnight') -Recurse -Force -ErrorAction SilentlyContinue
}
