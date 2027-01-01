<#
.SYNOPSIS
  NetRoute core + CLI for Windows: multi-NIC, multi-route and NIC-binding manager.

.DESCRIPTION
  Shared engine used by the NetRoute NSH GUI and by the netroute.cmd CLI.
  Every mutating command requires an elevated (Administrator) PowerShell.
  All commands support -Json for machine-readable output.

.EXAMPLE
  .\netroute.ps1 -Command adapters -Json
  .\netroute.ps1 -Command routes -Action list -Json
  .\netroute.ps1 -Command routes -Action add -Destination 10.20.0.0/16 -InterfaceIndex 7 -NextHop 10.0.0.1 -Metric 15 -Persistent 1 -Json
  .\netroute.ps1 -Command routes -Action disable -Destination 10.20.0.0/16 -InterfaceIndex 7 -NextHop 10.0.0.1 -Json
  .\netroute.ps1 -Command routes -Action enable -Id r5d6e7f8 -Json
  .\netroute.ps1 -Command routes -Action history -Json
  .\netroute.ps1 -Command rules -Action add -Name "OpenAI via Tailscale" -MatchType domain -Match api.openai.com -InterfaceIndex 23 -Json
  .\netroute.ps1 -Command rules -Action update -Id r5d6e7f8 -Name "OpenAI via Tailscale" -MatchType domain -Match api.openai.com -InterfaceIndex 23 -Json
  .\netroute.ps1 -Command rules -Action test -Target api.openai.com -Json
  .\netroute.ps1 -Command rules -Action apply -Json
  .\netroute.ps1 -Command diagnose -Target 1.1.1.1 -Json

.NOTES
  -ResultFile <path> additionally writes the JSON result (UTF-8 without BOM) to that file so an
  elevated run started by the GUI can hand its result back to the non-elevated process.
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)][string]$Command = "",
  [Parameter(Position = 1)][string]$Action = "",
  [string]$Destination = "",
  [string]$NextHop = "",
  [string]$InterfaceIndex = "",
  [string]$Metric = "",
  [string]$Persistent = "",
  [string]$MatchType = "",
  [string]$Match = "",
  [string]$Name = "",
  [string]$Id = "",
  [string]$Target = "",
  [string]$OldDestination = "",
  [string]$OldInterfaceIndex = "",
  [string]$OldNextHop = "",
  [string]$Path = "",
  [string]$StateDir = "",
  [string]$ResultFile = "",
  [string]$Family = "",
  [string]$Automatic = "",
  [string]$Format = "json",
  [string]$Direction = "",
  [string]$Dns = "",
  [string]$Suffix = "",
  [string]$Port = "",
  [int]$Limit = 20,
  [int]$Interval = 5,
  [switch]$Json,
  [switch]$Force
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$script:IsWindowsHost = ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT) -or ($env:OS -eq "Windows_NT") -or ([bool]$env:WINDIR)
if (-not $script:IsWindowsHost) {
  if ($Json) {
    @{ ok = $false; error = "NetRoute core runs on Windows only." } | ConvertTo-Json -Compress
  } else {
    Write-Error "NetRoute core runs on Windows only."
  }
  exit 1
}

# ---------- state ----------
# $PSBoundParameters is per-function, so keep the script's own bound parameters to know
# whether an optional flag (e.g. -Suffix, -NextHop) was passed explicitly.
$script:BoundParams = $PSBoundParameters
if ([string]::IsNullOrWhiteSpace($StateDir)) {
  if ($env:LOCALAPPDATA) { $StateDir = Join-Path $env:LOCALAPPDATA "NetRoute" }
  else { $StateDir = Join-Path $HOME ".netroute" }
}
if (-not (Test-Path -LiteralPath $StateDir)) {
  New-Item -ItemType Directory -Path $StateDir -Force | Out-Null
}
$script:StateFile = Join-Path $StateDir "netroute-state.json"

function New-State {
  return [pscustomobject]@{
    version       = 1
    rules         = @()
    managedRoutes = @()
    lockedRoutes  = @()
    routeHistory  = @()
    lockStatus    = $null
    updatedAt     = (Get-Date).ToString("o")
  }
}

function Read-State {
  if (-not (Test-Path -LiteralPath $script:StateFile)) { return (New-State) }
  try {
    $raw = Get-Content -LiteralPath $script:StateFile -Raw -Encoding UTF8
    if ([string]::IsNullOrWhiteSpace($raw)) { return (New-State) }
    $obj = $raw | ConvertFrom-Json
    if ($null -eq $obj) { return (New-State) }
    if ($null -eq $obj.rules) { $obj | Add-Member -NotePropertyName rules -NotePropertyValue @() -Force }
    if ($null -eq $obj.managedRoutes) { $obj | Add-Member -NotePropertyName managedRoutes -NotePropertyValue @() -Force }
    if ($null -eq $obj.lockedRoutes) { $obj | Add-Member -NotePropertyName lockedRoutes -NotePropertyValue @() -Force }
    if ($null -eq $obj.routeHistory) { $obj | Add-Member -NotePropertyName routeHistory -NotePropertyValue @() -Force }
    if ($null -eq $obj.lockStatus) { $obj | Add-Member -NotePropertyName lockStatus -NotePropertyValue $null -Force }
    return $obj
  } catch {
    return (New-State)
  }
}

function Write-State($state) {
  $state.updatedAt = (Get-Date).ToString("o")
  $json = $state | ConvertTo-Json -Depth 8
  [System.IO.File]::WriteAllText($script:StateFile, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Fail([string]$message) {
  $payload = @{ ok = $false; error = $message } | ConvertTo-Json -Compress
  if ($global:__nrServe) {
    # A persistent serve host must never exit (it would kill the host process):
    # hand the same {ok:false,error} JSON payload back as an exception instead.
    $global:__nrServeFail = $payload
    throw ("NR_FAIL:" + $payload)
  }
  if ($Json) {
    Write-ResultFile $payload
    $payload
  } else {
    Write-Error $message
  }
  exit 1
}

function Emit($payload) {
  $text = $(if ($Json) { $payload | ConvertTo-Json -Depth 8 -Compress } else { $payload | ConvertTo-Json -Depth 8 })
  Write-ResultFile $text
  $text
}

# ---------- elevation result file ----------
# An elevated run is started with -ResultFile so the (non-elevated) caller can read the
# JSON result even though it cannot capture the elevated process's stdout.
function Write-ResultFile([string]$text) {
  if ([string]::IsNullOrWhiteSpace($ResultFile)) { return }
  try {
    [System.IO.File]::WriteAllText($ResultFile, $text, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}

function Test-Admin {
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

function Require-Admin {
  if (-not (Test-Admin)) {
    Fail "ADMIN_REQUIRED: Administrator privileges are required for this operation. Run NetRoute as Administrator (or start an elevated PowerShell)."
  }
}

# Every concrete Windows command the core executes is appended here and stored with the
# next audit entry, so "最近操作" can show exactly what ran.
$script:StepLog = New-Object System.Collections.ArrayList

function Add-Step([string]$command) {
  if ([string]::IsNullOrWhiteSpace($command)) { return }
  try {
    [void]$script:StepLog.Add($command)
    while ($script:StepLog.Count -gt 60) { $script:StepLog.RemoveAt(0) }
  } catch {}
}

function Format-CliArg([string]$value) {
  if ($null -eq $value -or $value -eq "") { return "''" }
  if ($value -match "[\s']") { return "'" + ($value -replace "'", "''") + "'" }
  return $value
}

function Write-Audit([string]$action, [string]$detail, [string]$Command = "") {
  try {
    $steps = @($script:StepLog)
    $script:StepLog.Clear()
    $entry = [ordered]@{ at = (Get-Date).ToString("o"); action = $action; detail = $detail; admin = (Test-Admin) }
    if (-not [string]::IsNullOrWhiteSpace($Command)) { $entry["command"] = $Command }
    if ($steps.Count -gt 0) { $entry["steps"] = @($steps) }
    $line = $entry | ConvertTo-Json -Compress
    Add-Content -LiteralPath (Join-Path $StateDir "audit.log") -Value $line -Encoding UTF8
  } catch {}
}

function Read-Audit([int]$limit = 20) {
  $file = Join-Path $StateDir "audit.log"
  if (-not (Test-Path -LiteralPath $file)) { return @() }
  $out = @()
  try {
    foreach ($line in @(Get-Content -LiteralPath $file -Tail $limit -Encoding UTF8)) {
      if ([string]::IsNullOrWhiteSpace($line)) { continue }
      try { $out += ($line | ConvertFrom-Json) } catch {}
    }
  } catch {}
  return @($out)
}

# ---------- helpers ----------
function Get-Family([string]$cidr) {
  if ($cidr -match ":") { return "IPv6" }
  return "IPv4"
}

function Convert-IPv4MaskToPrefix([string]$mask) {
  $addr = $null
  if (-not [System.Net.IPAddress]::TryParse($mask, [ref]$addr)) { return -1 }
  $bytes = $addr.GetAddressBytes()
  if ($bytes.Length -ne 4) { return -1 }
  $bits = ""
  foreach ($b in $bytes) { $bits += [Convert]::ToString($b, 2).PadLeft(8, "0") }
  if ($bits -notmatch "^1*0*$") { return -1 }
  return ($bits -replace "0", "").Length
}

function ConvertTo-Cidr([string]$value) {
  if ([string]::IsNullOrWhiteSpace($value)) { Fail "Destination is required (e.g. 10.20.0.0/16, 10.20.0.0/255.255.0.0 or 10.20.0.0 255.255.0.0)." }
  $text = $value.Trim()
  $text = $text -replace "\s*/\s*", "/"
  $text = $text -replace "\s+", "/"
  $parts = $text.Split("/")
  if ($parts.Count -ne 2) { Fail "Destination must be CIDR (10.20.0.0/16), dotted mask (10.20.0.0/255.255.0.0) or 'ip mask' (10.20.0.0 255.255.0.0)." }
  $addrText = $parts[0]
  $maskPart = $parts[1]
  $addr = $null
  if (-not [System.Net.IPAddress]::TryParse($addrText, [ref]$addr)) { Fail "Invalid destination address: $addrText" }
  if ($addr.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetworkV6) {
    $prefix = 0
    if (-not [int]::TryParse($maskPart, [ref]$prefix)) { Fail "IPv6 destinations need a prefix length, e.g. fd00::/64." }
    if ($prefix -lt 0 -or $prefix -gt 128) { Fail "IPv6 prefix length out of range: $prefix" }
    return "$addrText/$prefix"
  }
  $prefix = -1
  if ([int]::TryParse($maskPart, [ref]$prefix)) {
    if ($prefix -lt 0 -or $prefix -gt 32) { Fail "IPv4 prefix length out of range: $prefix" }
  } else {
    $prefix = Convert-IPv4MaskToPrefix $maskPart
    if ($prefix -lt 0) { Fail "Invalid netmask: $maskPart (use 0-32 or a dotted mask like 255.255.0.0)." }
  }
  return "$addrText/$prefix"
}

function Validate-Cidr([string]$cidr) {
  return (ConvertTo-Cidr $cidr)
}

function Get-IPv4Mask([int]$prefix) {
  $bytes = New-Object byte[] 4
  for ($i = 0; $i -lt 4; $i++) {
    $bits = [Math]::Min(8, [Math]::Max(0, $prefix - ($i * 8)))
    $bytes[$i] = [byte]((255 -shl (8 - $bits)) -band 255)
  }
  return ($bytes -join ".")
}

function Normalize-NextHop([string]$nextHop, [string]$family) {
  if ([string]::IsNullOrWhiteSpace($nextHop)) {
    if ($family -eq "IPv6") { return "::" }
    return "0.0.0.0"
  }
  $addr = $null
  if (-not [System.Net.IPAddress]::TryParse($nextHop, [ref]$addr)) { Fail "Invalid next hop: $nextHop" }
  return $nextHop
}

function Get-AdapterAlias([int]$ifIndex) {
  try {
    $adapter = Get-NetAdapter -InterfaceIndex $ifIndex -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($adapter) { return [string]$adapter.Name }
  } catch {}
  return "if$ifIndex"
}

function Get-AdapterGuid([int]$ifIndex) {
  try {
    $adapter = Get-NetAdapter -InterfaceIndex $ifIndex -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($adapter) { return [string]$adapter.InterfaceGuid }
  } catch {}
  return ""
}

function Resolve-InterfaceIndex([string]$guid, [string]$alias, [int]$fallback) {
  if (-not [string]::IsNullOrWhiteSpace($guid)) {
    try {
      $adapter = Get-NetAdapter -InterfaceGuid $guid -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($adapter) { return [int]$adapter.ifIndex }
    } catch {}
  }
  if (-not [string]::IsNullOrWhiteSpace($alias)) {
    try {
      $adapter = Get-NetAdapter -Name $alias -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($adapter) { return [int]$adapter.ifIndex }
    } catch {}
  }
  return $fallback
}

function Convert-IPv4ToUInt([string]$ip) {
  $bytes = [System.Net.IPAddress]::Parse($ip).GetAddressBytes()
  return ([uint32]$bytes[0] -shl 24) -bor ([uint32]$bytes[1] -shl 16) -bor ([uint32]$bytes[2] -shl 8) -bor [uint32]$bytes[3]
}

function Get-RuleConflicts($state) {
  $conflicts = @()
  $rules = @($state.rules)
  for ($i = 0; $i -lt $rules.Count; $i++) {
    for ($j = $i + 1; $j -lt $rules.Count; $j++) {
      $a = $rules[$i]; $b = $rules[$j]
      if (-not $a -or -not $b) { continue }
      if ($a.matchType -eq "domain" -and $b.matchType -eq "domain" -and ([string]$a.match).ToLowerInvariant() -eq ([string]$b.match).ToLowerInvariant()) {
        $conflicts += [pscustomobject]@{ ruleIds = @([string]$a.id, [string]$b.id); reason = "同一域名被多条规则匹配（#$($i + 1) 优先）"; severity = "warning" }
        continue
      }
      if ($a.matchType -eq "cidr" -and $b.matchType -eq "cidr") {
        $fa = Get-Family ([string]$a.match); $fb = Get-Family ([string]$b.match)
        if ($fa -ne $fb) { continue }
        $overlap = $false
        try {
          $pa = ([string]$a.match).Split("/"); $pb = ([string]$b.match).Split("/")
          $paPrefix = [int]$pa[1]; $pbPrefix = [int]$pb[1]
          if ($fa -eq "IPv4") {
            $ia = Convert-IPv4ToUInt $pa[0]; $ib = Convert-IPv4ToUInt $pb[0]
            $minPrefix = [Math]::Min($paPrefix, $pbPrefix)
            $mask = if ($minPrefix -eq 0) { [uint32]0 } else { [uint32](([uint64]4294967295 -shl (32 - $minPrefix)) -band [uint64]4294967295) }
            $overlap = (($ia -band $mask) -eq ($ib -band $mask))
          } else {
            $overlap = ([string]$pa[0] -eq [string]$pb[0])
          }
        } catch {}
        if ($overlap) {
          $conflicts += [pscustomobject]@{ ruleIds = @([string]$a.id, [string]$b.id); reason = "网段重叠（#$($i + 1) 与 #$($j + 1)，靠前的优先）"; severity = "warning" }
        }
      }
    }
  }
  return @($conflicts)
}

function Get-AdapterKind([string]$name, [string]$description) {
  $text = ("$name $description").ToLowerInvariant()
  if ($text -match "wi-?fi|wlan|wireless|无线") { return "wifi" }
  if ($text -match "wireguard|tailscale|openvpn|anyconnect|tap|tun|wintun|vpn|zerotier") { return "vpn" }
  if ($text -match "vethernet|hyper-v|vmware|virtualbox|vbox|bluetooth|pseudo|loopback") { return "virtual" }
  if ($text -match "ethernet|以太网|gbe|realtek|intel|usb lan") { return "ethernet" }
  return "other"
}

function Test-VirtualAdapter([string]$name, [string]$description) {
  $text = ("$name $description").ToLowerInvariant()
  return ($text -match "vethernet|hyper-v|vmware|virtualbox|vbox|virtual|tap|tun|wintun|wireguard|tailscale|vpn|loopback|pseudo|bluetooth|zerotier|anyconnect|openvpn")
}

function Get-Gateway([int]$ifIndex, [string]$destinationPrefix) {
  try {
    $route = Get-NetRoute -InterfaceIndex $ifIndex -DestinationPrefix $destinationPrefix -AddressFamily (Get-Family $destinationPrefix) -ErrorAction SilentlyContinue |
      Sort-Object RouteMetric | Select-Object -First 1
    if ($route) { return [string]$route.NextHop }
  } catch {}
  return $null
}

function Get-AdapterMetric([int]$ifIndex, [string]$family = "IPv4") {
  try {
    $entry = Get-NetIPInterface -InterfaceIndex $ifIndex -AddressFamily $family -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($entry) { return [int]$entry.InterfaceMetric }
  } catch {}
  return 0
}

function Get-AdapterList {
  $result = @()
  $adapters = @(Get-NetAdapter -ErrorAction SilentlyContinue)
  foreach ($a in $adapters) {
    $ifIndex = [int]$a.ifIndex
    $v4 = @()
    $v6 = @()
    try {
      $v4 = @(Get-NetIPAddress -InterfaceIndex $ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike "169.254.*" } | ForEach-Object { [string]$_.IPAddress })
      $v6 = @(Get-NetIPAddress -InterfaceIndex $ifIndex -AddressFamily IPv6 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike "fe80*" } | ForEach-Object { [string]$_.IPAddress })
    } catch {}
    $dns = @()
    try {
      $dns = @(Get-DnsClientServerAddress -InterfaceIndex $ifIndex -ErrorAction SilentlyContinue |
        ForEach-Object { @($_.ServerAddresses) } | Where-Object { $_ } | Select-Object -Unique | ForEach-Object { [string]$_ })
    } catch {}
    $gw4 = Get-Gateway $ifIndex "0.0.0.0/0"
    $gw6 = Get-Gateway $ifIndex "::/0"
    $kind = Get-AdapterKind ([string]$a.Name) ([string]$a.InterfaceDescription)
    $suffix = ""
    try { $dnsClient = Get-DnsClient -InterfaceIndex $ifIndex -ErrorAction SilentlyContinue | Select-Object -First 1; if ($dnsClient) { $suffix = [string]$dnsClient.ConnectionSpecificSuffix } } catch {}
    $result += [pscustomobject]@{
      id          = $ifIndex
      guid        = [string]$a.InterfaceGuid
      name        = [string]$a.Name
      description = [string]$a.InterfaceDescription
      mac         = [string]$a.MacAddress
      status      = [string]$a.Status
      linkSpeed   = [string]$a.LinkSpeed
      kind        = $kind
      virtual     = (Test-VirtualAdapter ([string]$a.Name) ([string]$a.InterfaceDescription))
      ipv4        = $v4
      ipv6        = $v6
      gateway4    = $gw4
      gateway6    = $gw6
      dns         = $dns
      suffix      = $suffix
      metric      = (Get-AdapterMetric $ifIndex "IPv4")
      metric6     = (Get-AdapterMetric $ifIndex "IPv6")
    }
  }
  return @($result | Sort-Object @{ Expression = { if ($_.status -eq "Up") { 0 } else { 1 } } }, @{ Expression = { $_.metric } }, @{ Expression = { $_.name } })
}

function Get-ManagedKey([string]$destination, [int]$ifIndex, [string]$nextHop) {
  return "$destination|$ifIndex|$nextHop"
}

# ---------- route history ----------
# Routes added through NetRoute are remembered (keyed by dest|ifIndex|nextHop) so they can
# be disabled (removed from the live table) and re-enabled at any time.
function Upsert-RouteHistory($state, [string]$dest, [int]$ifIndex, [string]$nextHop, [int]$metric, [bool]$persistent, [bool]$enabled) {
  $dest = Validate-Cidr $dest
  $nextHop = Normalize-NextHop $nextHop (Get-Family $dest)
  $key = Get-ManagedKey $dest $ifIndex $nextHop
  $history = @($state.routeHistory)
  $entry = $null
  foreach ($h in $history) {
    if (-not $h) { continue }
    if ((Get-ManagedKey ([string]$h.destination) ([int]$h.interfaceIndex) ([string]$h.nextHop)) -eq $key) { $entry = $h; break }
  }
  $now = (Get-Date).ToString("o")
  if ($entry) {
    $entry.metric = $metric
    $entry.persistent = $persistent
    $entry.enabled = $enabled
    $entry.updatedAt = $now
  } else {
    $entry = [pscustomobject]@{
      id             = [guid]::NewGuid().ToString("N").Substring(0, 8)
      family         = (Get-Family $dest)
      destination    = $dest
      nextHop        = $nextHop
      interfaceIndex = $ifIndex
      interfaceAlias = (Get-AdapterAlias $ifIndex)
      interfaceGuid  = (Get-AdapterGuid $ifIndex)
      metric         = $metric
      persistent     = $persistent
      enabled        = $enabled
      createdAt      = $now
      updatedAt      = $now
    }
    $state.routeHistory = @($history) + $entry
  }
}

function Remove-RouteHistory($state, [string]$dest, [int]$ifIndex, [string]$nextHop) {
  if ([string]::IsNullOrWhiteSpace($dest)) { return }
  $dest = Validate-Cidr $dest
  $nh = ""
  if (-not [string]::IsNullOrWhiteSpace($nextHop)) { $nh = Normalize-NextHop $nextHop (Get-Family $dest) }
  $kept = @()
  foreach ($h in @($state.routeHistory)) {
    if (-not $h) { continue }
    $same = ([string]$h.destination -eq $dest -and [int]$h.interfaceIndex -eq $ifIndex)
    if ($same -and $nh -ne "") { $same = ([string]$h.nextHop -eq $nh) }
    if (-not $same) { $kept += $h }
  }
  $state.routeHistory = @($kept)
}

function Get-RouteList($state) {
  $managed = @{}
  foreach ($m in @($state.managedRoutes)) {
    if ($m) { $managed[(Get-ManagedKey ([string]$m.destination) ([int]$m.interfaceIndex) ([string]$m.nextHop))] = $true }
  }
  $locked = @{}
  foreach ($l in @($state.lockedRoutes)) {
    if ($l) { $locked[[string]$l.key] = $true }
  }
  $persistent = @{}
  try {
    foreach ($p in @(Get-NetRoute -AddressFamily IPv4 -PolicyStore PersistentStore -ErrorAction SilentlyContinue)) {
      $persistent[(Get-ManagedKey ([string]$p.DestinationPrefix) ([int]$p.InterfaceIndex) ([string]$p.NextHop))] = $true
    }
    foreach ($p in @(Get-NetRoute -AddressFamily IPv6 -PolicyStore PersistentStore -ErrorAction SilentlyContinue)) {
      $persistent[(Get-ManagedKey ([string]$p.DestinationPrefix) ([int]$p.InterfaceIndex) ([string]$p.NextHop))] = $true
    }
  } catch {}
  $result = @()
  $all = @()
  try { $all += @(Get-NetRoute -AddressFamily IPv4 -PolicyStore ActiveStore -ErrorAction SilentlyContinue) } catch {}
  try { $all += @(Get-NetRoute -AddressFamily IPv6 -PolicyStore ActiveStore -ErrorAction SilentlyContinue) } catch {}
  foreach ($r in $all) {
    $dest = [string]$r.DestinationPrefix
    $ifIndex = [int]$r.InterfaceIndex
    $nh = [string]$r.NextHop
    $key = Get-ManagedKey $dest $ifIndex $nh
    $result += [pscustomobject]@{
      id             = $key
      family         = (Get-Family $dest)
      destination    = $dest
      nextHop        = $nh
      interfaceIndex = $ifIndex
      interfaceAlias = (Get-AdapterAlias $ifIndex)
      interfaceGuid  = (Get-AdapterGuid $ifIndex)
      metric         = [int]$r.RouteMetric
      protocol       = [string]$r.Protocol
      persistent     = $persistent.ContainsKey($key)
      managed        = $managed.ContainsKey($key)
      locked         = $locked.ContainsKey($key)
    }
  }
  return @($result | Sort-Object @{ Expression = { if ($_.destination -eq "0.0.0.0/0" -or $_.destination -eq "::/0") { 0 } else { 1 } } }, @{ Expression = { $_.family } }, @{ Expression = { $_.destination } }, @{ Expression = { $_.metric } })
}

function Add-RouteInternal([string]$dest, [int]$ifIndex, [string]$nextHop, [int]$routeMetric, [bool]$persistent, $state) {
  $dest = Validate-Cidr $dest
  $family = Get-Family $dest
  $nextHop = Normalize-NextHop $nextHop $family
  $existing = @(Get-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -AddressFamily $family -ErrorAction SilentlyContinue |
    Where-Object { [string]$_.NextHop -eq $nextHop })
  if ($existing.Count -gt 0) {
    $same = $existing | Where-Object { [int]$_.RouteMetric -eq $routeMetric } | Select-Object -First 1
    if ($same) { return $same }
    foreach ($e in $existing) {
      Add-Step "Remove-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nextHop -AddressFamily $family -Confirm:`$false"
      try { Remove-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nextHop -AddressFamily $family -Confirm:$false -ErrorAction Stop } catch {}
    }
  }
  try {
    Add-Step "New-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nextHop -RouteMetric $routeMetric -PolicyStore ActiveStore"
    New-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nextHop -RouteMetric $routeMetric -PolicyStore ActiveStore -ErrorAction Stop | Out-Null
  } catch {
    if ($family -eq "IPv4") {
      $addr = $dest.Split("/")[0]
      $prefix = [int]$dest.Split("/")[1]
      $mask = Get-IPv4Mask $prefix
      Add-Step "route.exe add $addr mask $mask $nextHop metric $routeMetric if $ifIndex"
      & route.exe add $addr mask $mask $nextHop metric $routeMetric if $ifIndex | Out-Null
    } else {
      Add-Step "netsh.exe interface ipv6 add route $dest interface=$ifIndex nexthop=$nextHop metric=$routeMetric"
      & netsh.exe interface ipv6 add route $dest interface=$ifIndex nexthop=$nextHop metric=$routeMetric | Out-Null
    }
  }
  if ($persistent) {
    try {
      Add-Step "New-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nextHop -RouteMetric $routeMetric -PolicyStore PersistentStore"
      New-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nextHop -RouteMetric $routeMetric -PolicyStore PersistentStore -ErrorAction Stop | Out-Null
    } catch {
      try {
        if ($family -eq "IPv4") {
          $addr = $dest.Split("/")[0]
          $prefix = [int]$dest.Split("/")[1]
          $mask = Get-IPv4Mask $prefix
          Add-Step "route.exe -p add $addr mask $mask $nextHop metric $routeMetric if $ifIndex"
          & route.exe -p add $addr mask $mask $nextHop metric $routeMetric if $ifIndex | Out-Null
        } else {
          Add-Step "netsh.exe interface ipv6 add route $dest interface=$ifIndex nexthop=$nextHop metric=$routeMetric store=persistent"
          & netsh.exe interface ipv6 add route $dest interface=$ifIndex nexthop=$nextHop metric=$routeMetric store=persistent | Out-Null
        }
      } catch {
        Fail "Route added to the active store, but persisting it failed: $($_.Exception.Message)"
      }
    }
  }
  $key = Get-ManagedKey $dest $ifIndex $nextHop
  $list = @($state.managedRoutes | Where-Object { $_ -and $_.key -ne $key })
  $list += [pscustomobject]@{
    key            = $key
    destination    = $dest
    nextHop        = $nextHop
    interfaceIndex = $ifIndex
    metric         = $routeMetric
    persistent     = $persistent
    createdAt      = (Get-Date).ToString("o")
  }
  $state.managedRoutes = @($list)
  return [pscustomobject]@{
    id             = $key
    family         = $family
    destination    = $dest
    nextHop        = $nextHop
    interfaceIndex = $ifIndex
    interfaceAlias = (Get-AdapterAlias $ifIndex)
    metric         = $routeMetric
    protocol       = "NetMgmt"
    persistent     = $persistent
    managed        = $true
  }
}

function Remove-RouteInternal([string]$dest, [int]$ifIndex, [string]$nextHop, [bool]$persistent, $state, [bool]$allowDefault, [bool]$ignoreLock = $false) {
  $family = Get-Family $dest
  if (($dest -eq "0.0.0.0/0" -or $dest -eq "::/0") -and -not $allowDefault) {
    Fail "Refusing to delete the default route ($dest) without -Force. Deleting it can cut off networking."
  }
  $lockedKeys = @{}
  foreach ($l in @($state.lockedRoutes)) {
    if ($l) { $lockedKeys[[string]$l.key] = $true }
  }
  $removed = 0
  $matches = @()
  try {
    $matches = @(Get-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -AddressFamily $family -ErrorAction SilentlyContinue)
  } catch {}
  if (-not [string]::IsNullOrWhiteSpace($nextHop)) {
    $matches = @($matches | Where-Object { [string]$_.NextHop -eq $nextHop })
  }
  foreach ($m in $matches) {
    $nh = [string]$m.NextHop
    $lockKey = Get-ManagedKey $dest $ifIndex $nh
    if ($lockedKeys.ContainsKey($lockKey) -and -not $ignoreLock) {
      throw "Route $dest on interface $ifIndex is locked. Unlock it first."
    }
    try {
      Add-Step "Remove-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nh -AddressFamily $family -Confirm:`$false"
      Remove-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nh -AddressFamily $family -Confirm:$false -ErrorAction Stop
      $removed++
    } catch {
      try {
        if ($family -eq "IPv4") {
          Add-Step "route.exe delete $($dest.Split("/")[0]) $nh if $ifIndex"
          & route.exe delete $dest.Split("/")[0] $nh if $ifIndex | Out-Null
        } else {
          Add-Step "netsh.exe interface ipv6 delete route $dest interface=$ifIndex nexthop=$nh"
          & netsh.exe interface ipv6 delete route $dest interface=$ifIndex nexthop=$nh | Out-Null
        }
        $removed++
      } catch {}
    }
    if ($persistent) {
      try {
        Add-Step "Remove-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nh -AddressFamily $family -PolicyStore PersistentStore -Confirm:`$false"
        Remove-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nh -AddressFamily $family -PolicyStore PersistentStore -Confirm:$false -ErrorAction Stop
      } catch {
        try {
          if ($family -eq "IPv4") {
            Add-Step "route.exe -p delete $($dest.Split("/")[0]) $nh if $ifIndex"
            & route.exe delete $dest.Split("/")[0] $nh if $ifIndex | Out-Null
          } else {
            Add-Step "netsh.exe interface ipv6 delete route $dest interface=$ifIndex nexthop=$nh store=persistent"
            & netsh.exe interface ipv6 delete route $dest interface=$ifIndex nexthop=$nh store=persistent | Out-Null
          }
        } catch {}
      }
    }
    $key = Get-ManagedKey $dest $ifIndex $nh
    $state.managedRoutes = @($state.managedRoutes | Where-Object { $_ -and $_.key -ne $key })
  }
  if ($removed -eq 0) { Fail "No matching route found for $dest on interface $ifIndex." }
  return $removed
}

function Resolve-DomainAddresses([string]$domain) {
  $ips = @()
  try {
    $answers = @(Resolve-DnsName -Name $domain -ErrorAction Stop)
    foreach ($a in $answers) {
      if ($a.IPAddress) { $ips += [string]$a.IPAddress }
      elseif ($a.IP4Address) { $ips += [string]$a.IP4Address }
      elseif ($a.IP6Address) { $ips += [string]$a.IP6Address }
    }
  } catch {}
  if ($ips.Count -eq 0) {
    try {
      $addrs = [System.Net.Dns]::GetHostAddresses($domain)
      foreach ($a in $addrs) { $ips += [string]$a.IPAddressToString }
    } catch {}
  }
  return @($ips | Where-Object { $_ } | Select-Object -Unique)
}

# ---------- commands ----------
function Cmd-Adapters {
  $state = Read-State
  if ($Action.ToLowerInvariant() -eq "set-metric") {
    Require-Admin
    if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
    $ifIndex = 0
    if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
    $families = @("IPv4")
    if ([string]::IsNullOrWhiteSpace($Family) -or $Family -eq "IPv4") { $families = @("IPv4") }
    elseif ($Family -eq "IPv6") { $families = @("IPv6") }
    elseif ($Family -eq "Both") { $families = @("IPv4", "IPv6") }
    else { Fail "Family must be IPv4, IPv6 or Both." }
    $isAuto = ($Automatic -eq "1" -or $Automatic -eq "true" -or $Automatic -eq "True")
    $metricValue = 0
    if (-not $isAuto) {
      if ([string]::IsNullOrWhiteSpace($Metric)) { Fail "-Metric is required unless -Automatic 1." }
      if (-not [int]::TryParse($Metric, [ref]$metricValue) -or $metricValue -lt 0 -or $metricValue -gt 65535) {
        Fail "Invalid interface metric: $Metric (0-65535)."
      }
    }
    foreach ($fam in $families) {
      try {
        if ($isAuto) {
          Add-Step "Set-NetIPInterface -InterfaceIndex $ifIndex -AddressFamily $fam -AutomaticMetric Enabled"
          Set-NetIPInterface -InterfaceIndex $ifIndex -AddressFamily $fam -AutomaticMetric Enabled -ErrorAction Stop
        } else {
          Add-Step "Set-NetIPInterface -InterfaceIndex $ifIndex -AddressFamily $fam -AutomaticMetric Disabled -InterfaceMetric $metricValue"
          Set-NetIPInterface -InterfaceIndex $ifIndex -AddressFamily $fam -AutomaticMetric Disabled -InterfaceMetric $metricValue -ErrorAction Stop
        }
      } catch {
        Fail "Failed to update $fam interface metric on #${ifIndex}: $($_.Exception.Message)"
      }
    }
    Write-Audit "adapters.set-metric" "interface=$ifIndex families=$($families -join ',') automatic=$isAuto metric=$metricValue" "netroute.cmd adapters set-metric -InterfaceIndex $ifIndex -Family $(Format-CliArg $Family) $(if ($isAuto) { '-Automatic 1' } else { "-Metric $metricValue" })"
    Emit @{ ok = $true; adapters = (Get-AdapterList); updated = @{ interfaceIndex = $ifIndex; families = $families; family = $Family; automatic = $isAuto; metric = $(if ($isAuto) { $null } else { $metricValue }) } }
    return
  }
  if ($Action.ToLowerInvariant() -eq "set-dns") {
    Require-Admin
    if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
    $ifIndex = 0
    if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
    $servers = @()
    if (-not [string]::IsNullOrWhiteSpace($Dns)) {
      foreach ($item in ($Dns -split "[,;\s]+")) {
        if ([string]::IsNullOrWhiteSpace($item)) { continue }
        $addr = $null
        if (-not [System.Net.IPAddress]::TryParse($item.Trim(), [ref]$addr)) { Fail "Invalid DNS server address: $item" }
        $servers += $item.Trim()
      }
    }
    try {
      if ($servers.Count -eq 0) {
        Add-Step "Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ResetServerAddresses"
        Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ResetServerAddresses -ErrorAction Stop
      } else {
        Add-Step "Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ServerAddresses $($servers -join ',')"
        Set-DnsClientServerAddress -InterfaceIndex $ifIndex -ServerAddresses $servers -ErrorAction Stop
      }
    } catch {
      Fail "Failed to set DNS servers on #${ifIndex}: $($_.Exception.Message)"
    }
    if ($script:BoundParams.ContainsKey("Suffix")) {
      try {
        Add-Step "Set-DnsClient -InterfaceIndex $ifIndex -ConnectionSpecificSuffix '$Suffix'"
        Set-DnsClient -InterfaceIndex $ifIndex -ConnectionSpecificSuffix $Suffix -ErrorAction Stop
      } catch {
        Fail "Failed to set DNS suffix on #${ifIndex}: $($_.Exception.Message)"
      }
    }
    Write-Audit "adapters.set-dns" "interface=$ifIndex dns=$($servers -join ',') suffix=$Suffix" "netroute.cmd adapters set-dns -InterfaceIndex $ifIndex -Dns $(Format-CliArg ($servers -join ',')) -Suffix $(Format-CliArg $Suffix)"
    Emit @{ ok = $true; adapters = (Get-AdapterList); updated = @{ interfaceIndex = $ifIndex; dns = $servers; suffix = $Suffix } }
    return
  }
  Emit @{ ok = $true; adapters = (Get-AdapterList); stateDir = $StateDir }
}

function Cmd-Routes {
  $state = Read-State
  switch ($Action.ToLowerInvariant()) {
    "list" {
      Emit @{ ok = $true; routes = (Get-RouteList $state); stateDir = $StateDir }
      return
    }
    "add" {
      Require-Admin
      if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
      $ifIndex = 0
      if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
      $routeMetric = 25
      if (-not [string]::IsNullOrWhiteSpace($Metric)) { if (-not [int]::TryParse($Metric, [ref]$routeMetric)) { Fail "Invalid metric: $Metric" } }
      $isPersistent = ($Persistent -eq "1" -or $Persistent -eq "true" -or $Persistent -eq "True")
      $route = Add-RouteInternal $Destination $ifIndex $NextHop $routeMetric $isPersistent $state
      Upsert-RouteHistory $state ([string]$route.destination) $ifIndex ([string]$route.nextHop) $routeMetric $isPersistent $true
      Write-State $state
      Write-Audit "routes.add" "dest=$($route.destination) if=$ifIndex nextHop=$($route.nextHop) metric=$routeMetric persistent=$isPersistent" "netroute.cmd routes add -Destination $($route.destination) -InterfaceIndex $ifIndex -NextHop $($route.nextHop) -Metric $routeMetric -Persistent $(if ($isPersistent) { 1 } else { 0 })"
      Emit @{ ok = $true; route = $route }
      return
    }
    "delete" {
      Require-Admin
      if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
      $ifIndex = 0
      if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
      $isPersistent = ($Persistent -eq "1" -or $Persistent -eq "true" -or $Persistent -eq "True")
      try {
        $removed = Remove-RouteInternal $Destination $ifIndex $NextHop $isPersistent $state $Force
      } catch {
        Fail $_.Exception.Message
      }
      Remove-RouteHistory $state $Destination $ifIndex $NextHop
      Write-State $state
      Write-Audit "routes.delete" "dest=$Destination if=$ifIndex nextHop=$NextHop removed=$removed" "netroute.cmd routes delete -Destination $(Format-CliArg $Destination) -InterfaceIndex $ifIndex -NextHop $(Format-CliArg $NextHop) -Persistent $(if ($isPersistent) { 1 } else { 0 })$(if ($Force) { ' -Force' } else { '' })"
      Emit @{ ok = $true; removed = $removed; destination = $Destination }
      return
    }
    "update" {
      Require-Admin
      if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
      $ifIndex = 0
      if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
      $oldDest = $Destination; if ($OldDestination) { $oldDest = $OldDestination }
      $oldIf = $ifIndex; if ($OldInterfaceIndex) { [void][int]::TryParse($OldInterfaceIndex, [ref]$oldIf) }
      $oldNh = $NextHop; if ($OldNextHop) { $oldNh = $OldNextHop }
      $oldFamily = Get-Family $oldDest
      $oldLockKey = Get-ManagedKey $oldDest $oldIf (Normalize-NextHop $oldNh $oldFamily)
      foreach ($l in @($state.lockedRoutes)) {
        if ($l -and [string]$l.key -eq $oldLockKey) { Fail "Route $oldDest on interface $oldIf is locked. Unlock it first." }
      }
      $oldPersistent = $false
      $oldMetric = 25
      try {
        $oldRoute = Get-NetRoute -DestinationPrefix $oldDest -InterfaceIndex $oldIf -AddressFamily $oldFamily -ErrorAction SilentlyContinue |
          Where-Object { [string]$_.NextHop -eq (Normalize-NextHop $oldNh $oldFamily) } | Select-Object -First 1
        if ($oldRoute) { $oldMetric = [int]$oldRoute.RouteMetric }
      } catch {}
      $routeMetric = 25
      if (-not [string]::IsNullOrWhiteSpace($Metric)) { if (-not [int]::TryParse($Metric, [ref]$routeMetric)) { Fail "Invalid metric: $Metric" } }
      $isPersistent = ($Persistent -eq "1" -or $Persistent -eq "true" -or $Persistent -eq "True")
      try { [void](Remove-RouteInternal $oldDest $oldIf $oldNh $oldPersistent $state $true) } catch {}
      try {
        $route = Add-RouteInternal $Destination $ifIndex $NextHop $routeMetric $isPersistent $state
      } catch {
        try { [void](Add-RouteInternal $oldDest $oldIf $oldNh $oldMetric $oldPersistent $state) } catch {}
        Fail "Update failed, previous route restored: $($_.Exception.Message)"
      }
      Remove-RouteHistory $state $oldDest $oldIf $oldNh
      Upsert-RouteHistory $state ([string]$route.destination) $ifIndex ([string]$route.nextHop) $routeMetric $isPersistent $true
      Write-State $state
      Write-Audit "routes.update" "old=$oldDest->$Destination if=$ifIndex nextHop=$NextHop metric=$routeMetric" "netroute.cmd routes update -OldDestination $oldDest -OldInterfaceIndex $oldIf -OldNextHop $(Format-CliArg $oldNh) -Destination $(Format-CliArg $Destination) -InterfaceIndex $ifIndex -NextHop $(Format-CliArg $NextHop) -Metric $routeMetric -Persistent $(if ($isPersistent) { 1 } else { 0 })"
      Emit @{ ok = $true; route = $route }
      return
    }
    "disable" {
      Require-Admin
      if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
      $ifIndex = 0
      if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
      $dest = Validate-Cidr $Destination
      $family = Get-Family $dest
      $nh = Normalize-NextHop $NextHop $family
      $key = Get-ManagedKey $dest $ifIndex $nh
      $entry = $null
      foreach ($h in @($state.routeHistory)) {
        if (-not $h) { continue }
        if ((Get-ManagedKey ([string]$h.destination) ([int]$h.interfaceIndex) ([string]$h.nextHop)) -eq $key) { $entry = $h; break }
      }
      $routeMetric = 25
      if ($entry) { $routeMetric = [int]$entry.metric }
      $isPersistent = $false
      if ($entry) { $isPersistent = [bool]$entry.persistent }
      if ($script:BoundParams.ContainsKey("Persistent")) {
        $isPersistent = ($Persistent -eq "1" -or $Persistent -eq "true" -or $Persistent -eq "True")
      }
      try {
        $live = Get-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -AddressFamily $family -ErrorAction SilentlyContinue |
          Where-Object { [string]$_.NextHop -eq $nh } | Sort-Object RouteMetric | Select-Object -First 1
        if ($live) { $routeMetric = [int]$live.RouteMetric }
      } catch {}
      try {
        [void](Remove-RouteInternal $dest $ifIndex $nh $isPersistent $state $Force)
      } catch {
        Fail $_.Exception.Message
      }
      # The route leaves the live table but stays in history so it can be re-enabled later.
      Upsert-RouteHistory $state $dest $ifIndex $nh $routeMetric $isPersistent $false
      Write-State $state
      Write-Audit "routes.disable" "dest=$dest if=$ifIndex nextHop=$nh metric=$routeMetric persistent=$isPersistent" "netroute.cmd routes disable -Destination $dest -InterfaceIndex $ifIndex -NextHop $nh -Persistent $(if ($isPersistent) { 1 } else { 0 })$(if ($Force) { ' -Force' } else { '' })"
      Emit @{ ok = $true; disabled = $true; destination = $dest; history = @($state.routeHistory) }
      return
    }
    "enable" {
      Require-Admin
      if ([string]::IsNullOrWhiteSpace($Id)) { Fail "-Id is required." }
      $historyId = $Id.Trim()
      $entry = @($state.routeHistory) | Where-Object { $_ -and [string]$_.id -eq $historyId } | Select-Object -First 1
      if (-not $entry) { Fail "Route history not found: $historyId" }
      $dest = [string]$entry.destination
      $ifIndex = [int]$entry.interfaceIndex
      $nh = [string]$entry.nextHop
      $routeMetric = [int]$entry.metric
      $isPersistent = [bool]$entry.persistent
      try {
        $route = Add-RouteInternal $dest $ifIndex $nh $routeMetric $isPersistent $state
      } catch {
        Fail "Failed to re-enable route ${dest}: $($_.Exception.Message)"
      }
      Upsert-RouteHistory $state $dest $ifIndex $nh $routeMetric $isPersistent $true
      Write-State $state
      Write-Audit "routes.enable" "id=$historyId dest=$dest if=$ifIndex nextHop=$nh metric=$routeMetric" "netroute.cmd routes enable -Id $historyId"
      Emit @{ ok = $true; route = $route; history = @($state.routeHistory) }
      return
    }
    "forget" {
      if ([string]::IsNullOrWhiteSpace($Id)) { Fail "-Id is required." }
      $historyId = $Id.Trim()
      $entry = @($state.routeHistory) | Where-Object { $_ -and [string]$_.id -eq $historyId } | Select-Object -First 1
      if (-not $entry) { Emit @{ ok = $true; removed = 0; missing = $true; removedRoutes = 0; history = @($state.routeHistory) }; return }
      $removedRoutes = 0
      if ([bool]$entry.enabled) {
        Require-Admin
        try {
          $removedRoutes = Remove-RouteInternal ([string]$entry.destination) ([int]$entry.interfaceIndex) ([string]$entry.nextHop) ([bool]$entry.persistent) $state $true
        } catch {
          Fail $_.Exception.Message
        }
      }
      $state.routeHistory = @($state.routeHistory | Where-Object { $_ -and [string]$_.id -ne $historyId })
      Write-State $state
      Write-Audit "routes.forget" "id=$historyId dest=$($entry.destination) removedRoutes=$removedRoutes" "netroute.cmd routes forget -Id $historyId"
      Emit @{ ok = $true; removed = 1; missing = $false; removedRoutes = $removedRoutes; history = @($state.routeHistory) }
      return
    }
    "history" {
      Emit @{ ok = $true; history = @($state.routeHistory) }
      return
    }
    "snapshot" {
      $stamp = (Get-Date).ToString("yyyyMMdd-HHmmss")
      $file = Join-Path $StateDir "snapshot-$stamp.json"
      $snap = [pscustomobject]@{
        createdAt = (Get-Date).ToString("o")
        routes    = (Get-RouteList $state)
        rules     = @($state.rules)
        managed   = @($state.managedRoutes)
      }
      [System.IO.File]::WriteAllText($file, ($snap | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
      Write-Audit "routes.snapshot" "path=$file" "netroute.cmd routes snapshot"
      Emit @{ ok = $true; path = $file; routes = @($snap.routes).Count; rules = @($snap.rules).Count }
      return
    }
    "restore" {
      Require-Admin
      $file = $Path
      if ([string]::IsNullOrWhiteSpace($file)) {
        $latest = Get-ChildItem -LiteralPath $StateDir -Filter "snapshot-*.json" | Sort-Object Name -Descending | Select-Object -First 1
        if (-not $latest) { Fail "No snapshot found in $StateDir." }
        $file = $latest.FullName
      }
      if (-not (Test-Path -LiteralPath $file)) { Fail "Snapshot not found: $file" }
      $snap = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
      $active = Get-RouteList $state
      $activeKeys = @{}
      foreach ($r in $active) { $activeKeys[[string]$r.id] = $true }
      $added = 0
      foreach ($r in @($snap.routes)) {
        if (-not $r) { continue }
        $key = Get-ManagedKey ([string]$r.destination) ([int]$r.interfaceIndex) ([string]$r.nextHop)
        if ($activeKeys.ContainsKey($key)) { continue }
        if ($r.destination -eq "0.0.0.0/0" -or $r.destination -eq "::/0") { continue }
        try {
          [void](Add-RouteInternal ([string]$r.destination) ([int]$r.interfaceIndex) ([string]$r.nextHop) ([int]$r.metric) ([bool]$r.persistent) $state)
          $added++
        } catch {}
      }
      if ($snap.rules) { $state.rules = @($snap.rules) }
      Write-State $state
      Write-Audit "routes.restore" "path=$file addedRoutes=$added rules=$(@($state.rules).Count)" "netroute.cmd routes restore -Path $(Format-CliArg $file)"
      Emit @{ ok = $true; path = $file; addedRoutes = $added; rules = @($state.rules).Count }
      return
    }
    "export" {
      $fmt = $(if ([string]::IsNullOrWhiteSpace($Format)) { "json" } else { $Format.ToLowerInvariant() })
      $out = $Path
      if ([string]::IsNullOrWhiteSpace($out)) {
        if ($fmt -eq "script") { $out = Join-Path $StateDir "netroute-routes.cmd" }
        elseif ($fmt -eq "csv") { $out = Join-Path $StateDir "netroute-routes.csv" }
        else { $out = Join-Path $StateDir "netroute-export.json" }
      }
      if ($fmt -eq "script") {
        $lines = @("# NetRoute exported routes", "# generated " + (Get-Date).ToString("o"), "@echo off", "rem Run as Administrator", "")
        foreach ($r in @(Get-RouteList $state)) {
          if (-not $r) { continue }
          $dest = [string]$r.destination
          $addr = $dest.Split("/")[0]
          $prefix = [int]$dest.Split("/")[1]
          if ($r.family -eq "IPv4") {
            $mask = Get-IPv4Mask $prefix
            $line = "route add $addr mask $mask $($r.nextHop) metric $($r.metric) if $($r.interfaceIndex)"
            if ($r.persistent) { $line = "route -p add $addr mask $mask $($r.nextHop) metric $($r.metric) if $($r.interfaceIndex)" }
            $lines += $line
          } else {
            $line = "netsh interface ipv6 add route $dest interface=$($r.interfaceIndex) nexthop=$($r.nextHop) metric=$($r.metric)"
            if ($r.persistent) { $line += " store=persistent" }
            $lines += $line
          }
        }
        [System.IO.File]::WriteAllText($out, ($lines -join "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
      } elseif ($fmt -eq "csv") {
        $rows = @("family,destination,nextHop,interfaceIndex,interfaceAlias,metric,protocol,persistent,locked")
        foreach ($r in @(Get-RouteList $state)) {
          if (-not $r) { continue }
          $alias = ([string]$r.interfaceAlias).Replace('"', '""')
          $rows += ('{0},{1},{2},{3},"{4}",{5},{6},{7},{8}' -f $r.family, $r.destination, $r.nextHop, $r.interfaceIndex, $alias, $r.metric, $r.protocol, $r.persistent, $r.locked)
        }
        [System.IO.File]::WriteAllText($out, ($rows -join "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
      } else {
        $payload = [pscustomobject]@{
          exportedAt = (Get-Date).ToString("o")
          rules      = @($state.rules)
          managed    = @($state.managedRoutes)
          locked     = @($state.lockedRoutes)
        }
        [System.IO.File]::WriteAllText($out, ($payload | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
      }
      Write-Audit "routes.export" "format=$fmt path=$out" "netroute.cmd routes export -Format $(Format-CliArg $fmt) -Path $(Format-CliArg $out)"
      Emit @{ ok = $true; path = $out; format = $fmt }
      return
    }
    "import" {
      if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path -LiteralPath $Path)) { Fail "Provide an existing -Path for import." }
      $payload = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($payload.rules) { $state.rules = @($payload.rules) }
      if ($payload.managed) { $state.managedRoutes = @($payload.managed) }
      Write-State $state
      Emit @{ ok = $true; rules = @($state.rules).Count }
      return
    }
    default { Fail "Unknown routes action '$Action'. Use list|add|delete|update|disable|enable|forget|history|snapshot|restore|export|import." }
  }
}

function Resolve-DomainRecords([string]$domain) {
  $records = @()
  try {
    $answers = @(Resolve-DnsName -Name $domain -ErrorAction Stop)
    foreach ($a in $answers) {
      $ip = $null
      if ($a.IPAddress) { $ip = [string]$a.IPAddress }
      elseif ($a.IP4Address) { $ip = [string]$a.IP4Address }
      elseif ($a.IP6Address) { $ip = [string]$a.IP6Address }
      if ($ip) {
        $ttl = 0
        try { if ($null -ne $a.TTL) { $ttl = [int]$a.TTL } } catch {}
        $records += [pscustomobject]@{ ip = $ip; ttl = $ttl }
      }
    }
  } catch {}
  if ($records.Count -eq 0) {
    try {
      foreach ($a in [System.Net.Dns]::GetHostAddresses($domain)) {
        $records += [pscustomobject]@{ ip = [string]$a.IPAddressToString; ttl = 0 }
      }
    } catch {}
  }
  $map = @{}
  foreach ($r in $records) {
    if (-not $map.ContainsKey($r.ip) -or $r.ttl -gt $map[$r.ip]) { $map[$r.ip] = $r.ttl }
  }
  $out = @()
  foreach ($k in $map.Keys) { $out += [pscustomobject]@{ ip = [string]$k; ttl = [int]$map[$k] } }
  return @($out)
}

function Test-IPInCidr([string]$ip, [string]$cidr) {
  try {
    $parts = ([string]$cidr).Split("/")
    if ($parts.Count -ne 2) { return $false }
    $network = [System.Net.IPAddress]::Parse($parts[0])
    $address = [System.Net.IPAddress]::Parse($ip)
    if ($network.AddressFamily -ne $address.AddressFamily) { return $false }
    $prefix = 0
    if (-not [int]::TryParse($parts[1], [ref]$prefix)) { return $false }
    $netBytes = $network.GetAddressBytes()
    $ipBytes = $address.GetAddressBytes()
    if ($prefix -lt 0 -or $prefix -gt ($netBytes.Length * 8)) { return $false }
    $fullBytes = [Math]::Floor($prefix / 8)
    for ($i = 0; $i -lt $fullBytes; $i++) { if ($netBytes[$i] -ne $ipBytes[$i]) { return $false } }
    $rem = $prefix % 8
    if ($rem -gt 0) {
      $mask = [byte]((255 -shl (8 - $rem)) -band 255)
      if (($netBytes[$fullBytes] -band $mask) -ne ($ipBytes[$fullBytes] -band $mask)) { return $false }
    }
    return $true
  } catch {
    return $false
  }
}

function Get-WinningRoute([string]$ip, $routes) {
  $best = $null
  $bestPrefix = -1
  $bestMetric = [int]::MaxValue
  $family = Get-Family $ip
  foreach ($r in @($routes)) {
    if (-not $r) { continue }
    $dest = [string]$r.destination
    if ((Get-Family $dest) -ne $family) { continue }
    if (-not (Test-IPInCidr $ip $dest)) { continue }
    $prefix = 0
    [void][int]::TryParse(($dest.Split("/")[1]), [ref]$prefix)
    if ($prefix -gt $bestPrefix -or ($prefix -eq $bestPrefix -and [int]$r.metric -lt $bestMetric)) {
      $best = $r
      $bestPrefix = $prefix
      $bestMetric = [int]$r.metric
    }
  }
  return $best
}

function Invoke-RuleApplyTransaction($state) {
  $beforeRulesJson = ($state.rules | ConvertTo-Json -Depth 8)
  $beforeManaged = @($state.managedRoutes)
  $applied = @(); $errors = @(); $diff = @(); $addedKeys = @(); $seen = @{}
  $rules = @($state.rules)
  for ($i = 0; $i -lt $rules.Count; $i++) {
    $rule = $rules[$i]
    if (-not $rule -or -not [bool]$rule.enabled) { continue }
    $resolvedIf = Resolve-InterfaceIndex ([string]$rule.interfaceGuid) ([string]$rule.interfaceAlias) ([int]$rule.interfaceIndex)
    $rule.interfaceIndex = $resolvedIf
    $rule.interfaceAlias = Get-AdapterAlias $resolvedIf
    $rule.interfaceGuid = Get-AdapterGuid $resolvedIf
    $targets = @(); $resolvedIps = @(); $minTtl = 0
    if ($rule.matchType -eq "cidr") {
      $targets = @([string]$rule.match)
    } else {
      Add-Step "Resolve-DnsName -Name $($rule.match) -Type A"
      $records = @(Resolve-DomainRecords ([string]$rule.match))
      foreach ($rec in $records) {
        $resolvedIps += [string]$rec.ip
        if ($minTtl -eq 0 -or ([int]$rec.ttl -gt 0 -and [int]$rec.ttl -lt $minTtl)) { $minTtl = [int]$rec.ttl }
        if ([string]$rec.ip -match ":") { $targets += "$($rec.ip)/128" } else { $targets += "$($rec.ip)/32" }
      }
      if ($targets.Count -eq 0) {
        $errors += [pscustomobject]@{ ruleId = $rule.id; name = $rule.name; destination = [string]$rule.match; error = "DNS 解析失败，未得到 A/AAAA 记录" }
        continue
      }
    }
    $rule.resolvedIps = @($resolvedIps)
    $rule.lastTtl = $minTtl
    $rule.lastResolvedAt = (Get-Date).ToString("o")
    $newApplied = @(); $hit = $false
    foreach ($dest in $targets) {
      $family = Get-Family $dest
      $nh = [string]$rule.nextHop
      if ([string]::IsNullOrWhiteSpace($nh)) {
        $gw = Get-Gateway $resolvedIf $(if ($family -eq "IPv6") { "::/0" } else { "0.0.0.0/0" })
        if ($gw) { $nh = $gw }
      }
      $destKey = "$dest|$resolvedIf"
      if ($seen.ContainsKey($destKey)) {
        $diff += [pscustomobject]@{ action = "skip"; destination = $dest; interfaceIndex = $resolvedIf; nextHop = $nh; ruleId = $rule.id; ruleName = $rule.name; reason = "被更高优先级规则覆盖" }
        continue
      }
      $effectiveMetric = [int]$rule.metric + $i
      try {
        $route = Add-RouteInternal $dest $resolvedIf $nh $effectiveMetric $false $state
        $newApplied += $route.id; $addedKeys += $route.id; $seen[$destKey] = $true; $hit = $true
        $applied += [pscustomobject]@{ ruleId = $rule.id; name = $rule.name; destination = $dest; interfaceIndex = $resolvedIf; nextHop = $route.nextHop; metric = $effectiveMetric; ok = $true }
        $diff += [pscustomobject]@{ action = "add"; destination = $dest; interfaceIndex = $resolvedIf; nextHop = $route.nextHop; metric = $effectiveMetric; ruleId = $rule.id; ruleName = $rule.name; reason = "应用规则 #$($i + 1)" }
      } catch {
        $errors += [pscustomobject]@{ ruleId = $rule.id; name = $rule.name; destination = $dest; error = $_.Exception.Message }
      }
    }
    $rule.applied = @($newApplied)
    if ($hit) { $rule.hits = [int]$rule.hits + 1 }
    $rules[$i] = $rule
  }
  $state.rules = @($rules)
  if ($errors.Count -gt 0) {
    foreach ($key in ($addedKeys | Select-Object -Unique)) {
      $parts = ([string]$key).Split("|")
      if ($parts.Count -ge 3) { try { [void](Remove-RouteInternal $parts[0] ([int]$parts[1]) $parts[2] $false $state $true $true) } catch {} }
    }
    if ([string]::IsNullOrWhiteSpace($beforeRulesJson)) { $state.rules = @() } else { $state.rules = @($beforeRulesJson | ConvertFrom-Json) }
    $state.managedRoutes = @($beforeManaged)
    foreach ($d in $diff) { if ($d.action -eq "add") { $d.action = "rolled-back" } }
    return [pscustomobject]@{ success = $false; rolledBack = $true; applied = @(); errors = $errors; diff = $diff }
  }
  return [pscustomobject]@{ success = $true; rolledBack = $false; applied = $applied; errors = @(); diff = $diff }
}

function Invoke-RuleRefresh($state) {
  $changed = @(); $errors = @()
  $rules = @($state.rules)
  for ($ruleIndex = 0; $ruleIndex -lt $rules.Count; $ruleIndex++) {
    $rule = $rules[$ruleIndex]
    if (-not $rule -or -not [bool]$rule.enabled -or $rule.matchType -ne "domain") { continue }
    Add-Step "Resolve-DnsName -Name $($rule.match) -Type A"
    $records = @(Resolve-DomainRecords ([string]$rule.match))
    $ips = @($records | ForEach-Object { [string]$_.ip } | Sort-Object -Unique)
    $oldIps = @(@($rule.resolvedIps) | Where-Object { $_ } | Sort-Object -Unique)
    if (($ips -join ",") -eq ($oldIps -join ",")) { continue }
    if ($ips.Count -eq 0) { $errors += [pscustomobject]@{ ruleId = $rule.id; name = $rule.name; error = "DNS 解析失败" }; continue }
    foreach ($key in @($rule.applied)) {
      if (-not $key) { continue }
      $parts = ([string]$key).Split("|")
      if ($parts.Count -ge 3) { try { [void](Remove-RouteInternal $parts[0] ([int]$parts[1]) $parts[2] $false $state $false $true) } catch {} }
    }
    $resolvedIf = Resolve-InterfaceIndex ([string]$rule.interfaceGuid) ([string]$rule.interfaceAlias) ([int]$rule.interfaceIndex)
    $rule.interfaceIndex = $resolvedIf
    $newApplied = @(); $minTtl = 0
    foreach ($rec in $records) {
      $dest = $(if ([string]$rec.ip -match ":") { "$($rec.ip)/128" } else { "$($rec.ip)/32" })
      $family = Get-Family $dest
      $nh = [string]$rule.nextHop
      if ([string]::IsNullOrWhiteSpace($nh)) {
        $gw = Get-Gateway $resolvedIf $(if ($family -eq "IPv6") { "::/0" } else { "0.0.0.0/0" })
        if ($gw) { $nh = $gw }
      }
      try {
        # Match Invoke-RuleApplyTransaction: the effective metric is the rule metric plus
        # the rule's index in $state.rules, so a refreshed route keeps its priority offset.
        $route = Add-RouteInternal $dest $resolvedIf $nh ([int]$rule.metric + $ruleIndex) $false $state
        $newApplied += $route.id
      } catch {
        $errors += [pscustomobject]@{ ruleId = $rule.id; name = $rule.name; error = $_.Exception.Message }
      }
      if ($minTtl -eq 0 -or ([int]$rec.ttl -gt 0 -and [int]$rec.ttl -lt $minTtl)) { $minTtl = [int]$rec.ttl }
    }
    $rule.applied = @($newApplied)
    $rule.resolvedIps = @($ips)
    $rule.lastTtl = $minTtl
    $rule.lastResolvedAt = (Get-Date).ToString("o")
    $changed += [pscustomobject]@{ ruleId = $rule.id; name = $rule.name; domain = [string]$rule.match; oldIps = @($oldIps); newIps = @($ips); ttl = $minTtl }
  }
  return [pscustomobject]@{ changed = @($changed); errors = @($errors) }
}

function Cmd-Rules {
  $state = Read-State
  switch ($Action.ToLowerInvariant()) {
    "list" {
      Emit @{ ok = $true; rules = @($state.rules); conflicts = (Get-RuleConflicts $state) }
      return
    }
    "add" {
      if ([string]::IsNullOrWhiteSpace($MatchType)) { Fail "-MatchType is required (cidr|domain)." }
      $mt = $MatchType.ToLowerInvariant()
      if ($mt -ne "cidr" -and $mt -ne "domain") { Fail "MatchType must be 'cidr' or 'domain'." }
      if ([string]::IsNullOrWhiteSpace($Match)) { Fail "-Match is required." }
      if ($mt -eq "cidr") { $Match = Validate-Cidr $Match }
      if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
      $ifIndex = 0
      if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
      $ruleMetric = 10
      if (-not [string]::IsNullOrWhiteSpace($Metric)) { if (-not [int]::TryParse($Metric, [ref]$ruleMetric)) { Fail "Invalid metric: $Metric" } }
      $ruleId = [guid]::NewGuid().ToString("N").Substring(0, 8)
      $rule = [pscustomobject]@{
        id             = $ruleId
        name           = $(if ($Name) { $Name } else { $Match })
        matchType      = $mt
        match          = $Match
        interfaceIndex = $ifIndex
        interfaceAlias = (Get-AdapterAlias $ifIndex)
        interfaceGuid  = (Get-AdapterGuid $ifIndex)
        nextHop        = $NextHop
        metric         = $ruleMetric
        enabled        = $true
        applied        = @()
        resolvedIps    = @()
        lastTtl        = 0
        lastResolvedAt = ""
        hits           = 0
        createdAt      = (Get-Date).ToString("o")
      }
      $state.rules = @($state.rules) + $rule
      Write-State $state
      Write-Audit "rules.add" "id=$ruleId matchType=$mt match=$Match if=$ifIndex metric=$ruleMetric" "netroute.cmd rules add -Name $(Format-CliArg $rule.name) -MatchType $mt -Match $(Format-CliArg $Match) -InterfaceIndex $ifIndex -NextHop $(Format-CliArg $NextHop) -Metric $ruleMetric"
      Emit @{ ok = $true; rule = $rule; rules = @($state.rules); conflicts = (Get-RuleConflicts $state) }
      return
    }
    "update" {
      if ([string]::IsNullOrWhiteSpace($Id)) { Fail "-Id is required." }
      $ruleId = $Id.Trim()
      $rules = @($state.rules)
      $ruleIdx = -1
      for ($i = 0; $i -lt $rules.Count; $i++) { if ($rules[$i] -and [string]$rules[$i].id -eq $ruleId) { $ruleIdx = $i; break } }
      if ($ruleIdx -lt 0) { Fail "Rule not found: $ruleId" }
      $rule = $rules[$ruleIdx]
      $mt = [string]$rule.matchType
      if (-not [string]::IsNullOrWhiteSpace($MatchType)) {
        $mt = $MatchType.ToLowerInvariant()
        if ($mt -ne "cidr" -and $mt -ne "domain") { Fail "MatchType must be 'cidr' or 'domain'." }
      }
      $matchValue = [string]$rule.match
      if (-not [string]::IsNullOrWhiteSpace($Match)) { $matchValue = $Match.Trim() }
      if ([string]::IsNullOrWhiteSpace($matchValue)) { Fail "-Match is required." }
      if ($mt -eq "cidr") { $matchValue = Validate-Cidr $matchValue }
      if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
      $ifIndex = 0
      if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
      $ruleMetric = [int]$rule.metric
      if (-not [string]::IsNullOrWhiteSpace($Metric)) {
        if (-not [int]::TryParse($Metric, [ref]$ruleMetric) -or $ruleMetric -lt 0 -or $ruleMetric -gt 65535) { Fail "Invalid metric: $Metric" }
      }
      $removedRoutes = 0
      if (Test-Admin) {
        foreach ($key in @($rule.applied)) {
          if (-not $key) { continue }
          $parts = ([string]$key).Split("|")
          if ($parts.Count -ge 3) {
            try { $removedRoutes += Remove-RouteInternal $parts[0] ([int]$parts[1]) $parts[2] $false $state $false $true } catch {}
          }
        }
      }
      $rule.applied = @()
      if ($mt -ne [string]$rule.matchType -or $matchValue -ne [string]$rule.match) {
        # The old DNS answers belong to the old match; drop them until the next apply/refresh.
        $rule.resolvedIps = @()
        $rule.lastTtl = 0
        $rule.lastResolvedAt = ""
      }
      if (-not [string]::IsNullOrWhiteSpace($Name)) { $rule.name = $Name }
      $rule.matchType = $mt
      $rule.match = $matchValue
      $rule.interfaceIndex = $ifIndex
      $rule.interfaceAlias = (Get-AdapterAlias $ifIndex)
      $rule.interfaceGuid = (Get-AdapterGuid $ifIndex)
      if ($script:BoundParams.ContainsKey("NextHop")) { $rule.nextHop = $NextHop }
      $rule.metric = $ruleMetric
      $rules[$ruleIdx] = $rule
      $state.rules = @($rules)
      Write-State $state
      Write-Audit "rules.update" "id=$ruleId name=$($rule.name) matchType=$mt match=$matchValue if=$ifIndex metric=$ruleMetric removedRoutes=$removedRoutes" "netroute.cmd rules update -Id $ruleId -Name $(Format-CliArg $rule.name) -MatchType $mt -Match $(Format-CliArg $matchValue) -InterfaceIndex $ifIndex -NextHop $(Format-CliArg $rule.nextHop) -Metric $ruleMetric"
      Emit @{ ok = $true; rule = $rule; rules = @($state.rules); conflicts = (Get-RuleConflicts $state) }
      return
    }
    "delete" {
      if ([string]::IsNullOrWhiteSpace($Id)) { Fail "-Id is required." }
      $ruleId = $Id.Trim()
      $target = $state.rules | Where-Object { $_ -and [string]$_.id -eq $ruleId } | Select-Object -First 1
      if (-not $target) {
        Emit @{ ok = $true; removedRoutes = 0; missing = $true; rules = @($state.rules); conflicts = (Get-RuleConflicts $state) }
        return
      }
      $removedRoutes = 0
      if (Test-Admin) {
        foreach ($key in @($target.applied)) {
          if (-not $key) { continue }
          $parts = ([string]$key).Split("|")
          if ($parts.Count -ge 3) {
            try { $removedRoutes += Remove-RouteInternal $parts[0] ([int]$parts[1]) $parts[2] $false $state $false } catch {}
          }
        }
      }
      $state.rules = @($state.rules | Where-Object { $_ -and [string]$_.id -ne $ruleId })
      Write-State $state
      Write-Audit "rules.delete" "id=$ruleId removedRoutes=$removedRoutes" "netroute.cmd rules delete -Id $ruleId"
      Emit @{ ok = $true; removedRoutes = $removedRoutes; missing = $false; rules = @($state.rules); conflicts = (Get-RuleConflicts $state) }
      return
    }
    "toggle" {
      if ([string]::IsNullOrWhiteSpace($Id)) { Fail "-Id is required." }
      $target = $state.rules | Where-Object { $_.id -eq $Id } | Select-Object -First 1
      if (-not $target) { Fail "Rule not found: $Id" }
      $target.enabled = -not [bool]$target.enabled
      $state.rules = @($state.rules | ForEach-Object { if ($_.id -eq $Id) { $target } else { $_ } })
      Write-State $state
      Write-Audit "rules.toggle" "id=$Id enabled=$($target.enabled)" "netroute.cmd rules toggle -Id $Id"
      Emit @{ ok = $true; rule = $target; rules = @($state.rules) }
      return
    }
    "test" {
      # Read-only: needs no admin rights and never touches the state file.
      if ([string]::IsNullOrWhiteSpace($Target)) { Fail "-Target is required (a domain name or an IP address)." }
      $testTarget = $Target.Trim()
      $parsedAddress = $null
      $isDomain = -not [System.Net.IPAddress]::TryParse($testTarget, [ref]$parsedAddress)
      $records = @()
      if ($isDomain) {
        $records = @(Resolve-DomainRecords $testTarget)
      } else {
        $records = @([pscustomobject]@{ ip = $testTarget; ttl = 0 })
      }
      $testIps = @($records | ForEach-Object { [string]$_.ip })
      $allRules = @($state.rules)
      $matches = @()
      for ($i = 0; $i -lt $allRules.Count; $i++) {
        $rule = $allRules[$i]
        if (-not $rule -or -not [bool]$rule.enabled) { continue }
        $hit = $false
        if ([string]$rule.matchType -eq "domain") {
          $pattern = ([string]$rule.match).ToLowerInvariant()
          if ($isDomain) {
            $lowered = $testTarget.ToLowerInvariant()
            $hit = ($lowered -eq $pattern) -or $lowered.EndsWith("." + $pattern)
          } else {
            foreach ($known in @($rule.resolvedIps)) { if ([string]$known -eq $testTarget) { $hit = $true; break } }
          }
        } else {
          foreach ($ip in $testIps) { if (Test-IPInCidr $ip ([string]$rule.match)) { $hit = $true; break } }
        }
        if ($hit) {
          $matches += [pscustomobject]@{
            ruleId         = [string]$rule.id
            name           = [string]$rule.name
            matchType      = [string]$rule.matchType
            match          = [string]$rule.match
            interfaceIndex = [int]$rule.interfaceIndex
            interfaceAlias = [string]$rule.interfaceAlias
            nextHop        = [string]$rule.nextHop
            metric         = [int]$rule.metric
            priority       = ($i + 1)
            applied        = @($rule.applied)
          }
        }
      }
      $routeTable = @(Get-RouteList $state)
      $ipRoutes = @()
      foreach ($rec in $records) {
        $ip = [string]$rec.ip
        $best = Get-WinningRoute $ip $routeTable
        $ipRoutes += [pscustomobject]@{
          ip             = $ip
          ttl            = [int]$rec.ttl
          destination    = $(if ($best) { [string]$best.destination } else { $null })
          interfaceIndex = $(if ($best) { [int]$best.interfaceIndex } else { $null })
          interfaceAlias = $(if ($best) { [string]$best.interfaceAlias } else { "" })
          nextHop        = $(if ($best) { [string]$best.nextHop } else { "" })
          metric         = $(if ($best) { [int]$best.metric } else { $null })
          protocol       = $(if ($best) { [string]$best.protocol } else { "" })
        }
      }
      $first = $(if ($matches.Count -gt 0) { $matches[0] } else { $null })
      $effective = $false
      if ($first -and $ipRoutes.Count -gt 0) {
        $effective = $true
        foreach ($entry in $ipRoutes) {
          if ($null -eq $entry.interfaceIndex -or [int]$entry.interfaceIndex -ne [int]$first.interfaceIndex) { $effective = $false; break }
        }
      }
      Emit @{ ok = $true; result = [pscustomobject]@{
        target      = $testTarget
        isDomain    = $isDomain
        resolvedIps = @($records)
        matched     = $first
        matches     = @($matches)
        ipRoutes    = @($ipRoutes)
        effective   = $effective
      } }
      return
    }
    "reorder" {
      if ([string]::IsNullOrWhiteSpace($Id)) { Fail "-Id is required." }
      if ($Direction -ne "up" -and $Direction -ne "down") { Fail "-Direction must be up or down." }
      $rules = @($state.rules)
      $idx = -1
      for ($i = 0; $i -lt $rules.Count; $i++) { if ($rules[$i] -and $rules[$i].id -eq $Id) { $idx = $i; break } }
      if ($idx -lt 0) { Fail "Rule not found: $Id" }
      $swap = $(if ($Direction -eq "up") { $idx - 1 } else { $idx + 1 })
      if ($swap -lt 0 -or $swap -ge $rules.Count) { Emit @{ ok = $true; rules = @($rules); conflicts = (Get-RuleConflicts $state) }; return }
      $tmp = $rules[$idx]; $rules[$idx] = $rules[$swap]; $rules[$swap] = $tmp
      $state.rules = @($rules)
      Write-State $state
      Write-Audit "rules.reorder" "id=$Id direction=$Direction" "netroute.cmd rules reorder -Id $Id -Direction $Direction"
      Emit @{ ok = $true; rules = @($state.rules); conflicts = (Get-RuleConflicts $state) }
      return
    }
    "apply" {
      Require-Admin
      $result = Invoke-RuleApplyTransaction $state
      Write-State $state
      Write-Audit "rules.apply" "success=$($result.success) rolledBack=$($result.rolledBack) applied=$(@($result.applied).Count) errors=$(@($result.errors).Count)" "netroute.cmd rules apply"
      Emit @{ ok = $true; success = $result.success; rolledBack = $result.rolledBack; applied = @($result.applied); errors = @($result.errors); diff = @($result.diff); rules = @($state.rules); conflicts = (Get-RuleConflicts $state) }
      return
    }
    "refresh" {
      Require-Admin
      $result = Invoke-RuleRefresh $state
      Write-State $state
      Write-Audit "rules.refresh" "changed=$(@($result.changed).Count) errors=$(@($result.errors).Count)" "netroute.cmd rules refresh"
      Emit @{ ok = $true; changed = @($result.changed); errors = @($result.errors); rules = @($state.rules) }
      return
    }
    "clear" {
      Require-Admin
      $removed = 0
      $keys = @()
      foreach ($rule in @($state.rules)) {
        foreach ($key in @($rule.applied)) { if ($key) { $keys += [string]$key } }
      }
      foreach ($key in ($keys | Select-Object -Unique)) {
        $parts = $key.Split("|")
        if ($parts.Count -ge 3) {
          try { $removed += Remove-RouteInternal $parts[0] ([int]$parts[1]) $parts[2] $false $state $false } catch {}
        }
      }
      foreach ($rule in @($state.rules)) { $rule.applied = @() }
      Write-State $state
      Write-Audit "rules.clear" "removedRoutes=$removed" "netroute.cmd rules clear"
      Emit @{ ok = $true; removedRoutes = $removed; rules = @($state.rules); conflicts = (Get-RuleConflicts $state) }
      return
    }
    default { Fail "Unknown rules action '$Action'. Use list|add|update|delete|toggle|reorder|apply|refresh|clear|test." }
  }
}

function Invoke-LockReconcile($state) {
  # The watcher can run with zero locked routes (domain-rule refresh only): make that a
  # harmless no-op instead of stamping a bogus "全部锁定路由正常" lockStatus over $null.
  $lockedCount = @($state.lockedRoutes).Count
  if ($lockedCount -eq 0) {
    return [pscustomobject]@{
      ok          = $true
      relocked    = @()
      errors      = @()
      lockedCount = 0
      at          = $(if ($state.lockStatus) { [string]$state.lockStatus.at } else { (Get-Date).ToString("o") })
      message     = "没有锁定的路由"
    }
  }
  $relocked = @()
  $errors = @()
  $ok = $true
  foreach ($lock in @($state.lockedRoutes)) {
    if (-not $lock) { continue }
    $dest = [string]$lock.destination
    $ifIndex = Resolve-InterfaceIndex ([string]$lock.interfaceGuid) ([string]$lock.interfaceAlias) ([int]$lock.interfaceIndex)
    if ($ifIndex -ne [int]$lock.interfaceIndex) {
      $lock.interfaceIndex = $ifIndex
      $lock.interfaceAlias = Get-AdapterAlias $ifIndex
      $lock.interfaceGuid = Get-AdapterGuid $ifIndex
    }
    $nh = [string]$lock.nextHop
    $metric = [int]$lock.metric
    $family = Get-Family $dest
    $current = $null
    try {
      $current = @(Get-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -AddressFamily $family -ErrorAction SilentlyContinue |
        Where-Object { [string]$_.NextHop -eq $nh }) | Sort-Object RouteMetric | Select-Object -First 1
    } catch {}
    if ($current -and [int]$current.RouteMetric -eq $metric) {
      $lock.lastResult = "ok"
      $lock.lastError = ""
      $lock.lastCheckedAt = (Get-Date).ToString("o")
      continue
    }
    $reason = $(if ($current) { "metric-drift" } else { "missing" })
    try {
      if ($current -and [int]$current.RouteMetric -ne $metric) {
        try {
          Set-NetRoute -DestinationPrefix $dest -InterfaceIndex $ifIndex -NextHop $nh -RouteMetric $metric -AddressFamily $family -PolicyStore ActiveStore -ErrorAction Stop
          [void](Add-RouteInternal $dest $ifIndex $nh $metric ([bool]$lock.persistent) $state)
        } catch {
          [void](Add-RouteInternal $dest $ifIndex $nh $metric ([bool]$lock.persistent) $state)
        }
      } else {
        [void](Add-RouteInternal $dest $ifIndex $nh $metric ([bool]$lock.persistent) $state)
      }
      $lock.lastResult = "ok"
      $lock.lastError = ""
      $lock.lastCheckedAt = (Get-Date).ToString("o")
      $relocked += [pscustomobject]@{ key = [string]$lock.key; destination = $dest; interfaceIndex = $ifIndex; nextHop = $nh; metric = $metric; reason = $reason }
    } catch {
      $ok = $false
      $message = $_.Exception.Message
      $lock.lastResult = "error"
      $lock.lastError = $message
      $lock.lastCheckedAt = (Get-Date).ToString("o")
      $errors += [pscustomobject]@{ key = [string]$lock.key; destination = $dest; interfaceIndex = $ifIndex; nextHop = $nh; message = $message }
    }
  }
  $statusMessage = "全部锁定路由正常"
  if (-not $ok) { $statusMessage = "锁定失败：$($errors.Count) 条路由未能恢复" }
  elseif (@($relocked).Count -gt 0) { $statusMessage = "已重新锁定 $(@($relocked).Count) 条路由" }
  $state.lockStatus = [pscustomobject]@{
    at         = (Get-Date).ToString("o")
    ok         = $ok
    lockedCount = $lockedCount
    relocked   = @($relocked).Count
    errors     = @($errors).Count
    message    = $statusMessage
  }
  return [pscustomobject]@{
    ok          = $ok
    relocked    = @($relocked)
    errors      = @($errors)
    lockedCount = $lockedCount
    at          = $state.lockStatus.at
    message     = $statusMessage
  }
}

function Cmd-Lock {
  $state = Read-State
  switch ($Action.ToLowerInvariant()) {
    "list" {
      Emit @{ ok = $true; locked = @($state.lockedRoutes); status = $state.lockStatus }
      return
    }
    "add" {
      Require-Admin
      if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
      $ifIndex = 0
      if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
      $dest = Validate-Cidr $Destination
      $family = Get-Family $dest
      $nh = Normalize-NextHop $NextHop $family
      $metricValue = 25
      if (-not [string]::IsNullOrWhiteSpace($Metric)) { if (-not [int]::TryParse($Metric, [ref]$metricValue) -or $metricValue -lt 0 -or $metricValue -gt 65535) { Fail "Invalid metric: $Metric" } }
      $isPersistent = ($Persistent -eq "1" -or $Persistent -eq "true" -or $Persistent -eq "True")
      $key = Get-ManagedKey $dest $ifIndex $nh
      $entry = @($state.lockedRoutes | Where-Object { $_ -and $_.key -eq $key }) | Select-Object -First 1
      if (-not $entry) {
        try {
          [void](Add-RouteInternal $dest $ifIndex $nh $metricValue $isPersistent $state)
        } catch {
          Fail "Failed to lock route: $($_.Exception.Message)"
        }
        $entry = [pscustomobject]@{
          key            = $key
          destination    = $dest
          nextHop        = $nh
          interfaceIndex = $ifIndex
          interfaceAlias = (Get-AdapterAlias $ifIndex)
          interfaceGuid  = (Get-AdapterGuid $ifIndex)
          metric         = $metricValue
          persistent     = $isPersistent
          family         = $family
          lockedAt       = (Get-Date).ToString("o")
          lastResult     = "ok"
          lastError      = ""
          lastCheckedAt  = (Get-Date).ToString("o")
        }
        $state.lockedRoutes = @($state.lockedRoutes) + $entry
      }
      $state.lockStatus = [pscustomobject]@{
        at = (Get-Date).ToString("o"); ok = $true; lockedCount = @($state.lockedRoutes).Count; relocked = 0; errors = 0; message = "已锁定 $dest"
      }
      Write-State $state
      Write-Audit "lock.add" "dest=$dest if=$ifIndex nextHop=$nh metric=$metricValue persistent=$isPersistent" "netroute.cmd lock add -Destination $dest -InterfaceIndex $ifIndex -NextHop $nh -Metric $metricValue -Persistent $(if ($isPersistent) { 1 } else { 0 })"
      Emit @{ ok = $true; locked = @($state.lockedRoutes); entry = $entry; status = $state.lockStatus }
      return
    }
    "remove" {
      if ([string]::IsNullOrWhiteSpace($InterfaceIndex)) { Fail "-InterfaceIndex is required." }
      $ifIndex = 0
      if (-not [int]::TryParse($InterfaceIndex, [ref]$ifIndex)) { Fail "Invalid interface index: $InterfaceIndex" }
      $dest = Validate-Cidr $Destination
      $family = Get-Family $dest
      $nh = ""
      if (-not [string]::IsNullOrWhiteSpace($NextHop)) { $nh = Normalize-NextHop $NextHop $family }
      $before = @($state.lockedRoutes).Count
      $kept = @()
      foreach ($l in @($state.lockedRoutes)) {
        if (-not $l) { continue }
        $same = ([string]$l.destination -eq $dest -and [int]$l.interfaceIndex -eq $ifIndex)
        if ($same -and $nh -ne "") { $same = ([string]$l.nextHop -eq $nh) }
        if ($same) { continue }
        $kept += $l
      }
      $state.lockedRoutes = @($kept)
      if (@($state.lockedRoutes).Count -eq 0) { $state.lockStatus = $null }
      Write-State $state
      Write-Audit "lock.remove" "dest=$dest if=$ifIndex nextHop=$nh removed=$($before - @($state.lockedRoutes).Count)" "netroute.cmd lock remove -Destination $dest -InterfaceIndex $ifIndex -NextHop $nh"
      Emit @{ ok = $true; removed = ($before - @($state.lockedRoutes).Count); locked = @($state.lockedRoutes); status = $state.lockStatus }
      return
    }
    "reconcile" {
      Require-Admin
      $result = Invoke-LockReconcile $state
      Write-State $state
      Write-Audit "lock.reconcile" "ok=$($result.ok) relocked=$(@($result.relocked).Count) errors=$(@($result.errors).Count)" "netroute.cmd lock reconcile"
      Emit @{ ok = $true; result = $result; locked = @($state.lockedRoutes); status = $state.lockStatus }
      return
    }
    "watch" {
      Require-Admin
      # The watcher also refreshes enabled domain rules, so it may start with zero locked routes.
      $hasDomainRules = @($state.rules | Where-Object { $_ -and $_.enabled -and $_.matchType -eq "domain" }).Count -gt 0
      if (@($state.lockedRoutes).Count -eq 0 -and -not $hasDomainRules) { Fail "No locked routes or enabled domain rules to watch." }
      $intervalSec = 5
      if ($Interval -gt 0) { $intervalSec = $Interval }
      $mutex = New-Object System.Threading.Mutex($false, "Local\NetRouteLockWatcher")
      $hasHandle = $false
      try { $hasHandle = $mutex.WaitOne(0, $false) } catch { $hasHandle = $true }
      if (-not $hasHandle) { Fail "Another NetRoute lock watcher is already running." }
      $lastErrors = @{}
      $lastHeartbeat = [DateTime]::MinValue
      $tick = 0
      try {
        [Console]::Out.WriteLine((@{ type = "started"; locked = @($state.lockedRoutes).Count; interval = $intervalSec; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
        while ($true) {
          $state = Read-State
          $hasDomain = @($state.rules | Where-Object { $_ -and $_.enabled -and $_.matchType -eq "domain" }).Count -gt 0
          # Keep watching while locked routes OR enabled domain rules exist.
          if (@($state.lockedRoutes).Count -eq 0 -and -not $hasDomain) {
            [Console]::Out.WriteLine((@{ type = "stopped"; reason = "no-locked-routes"; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))
            [Console]::Out.Flush()
            break
          }
          $beforeLocks = @($state.lockedRoutes | Where-Object { $_ } | ForEach-Object {
            "$($_.key)|$($_.interfaceIndex)|$($_.metric)|$($_.lastResult)|$($_.lastError)"
          })
          $res = Invoke-LockReconcile $state
          $tick++
          $refresh = $null
          if ($tick % 15 -eq 0) {
            if ($hasDomain) {
              $refresh = Invoke-RuleRefresh $state
              foreach ($c in @($refresh.changed)) {
                [Console]::Out.WriteLine((@{ type = "rule-refreshed"; ruleId = $c.ruleId; name = $c.name; domain = $c.domain; oldIps = @($c.oldIps); newIps = @($c.newIps); ttl = $c.ttl; message = "域名规则已刷新：$($c.domain)"; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))
                [Console]::Out.Flush()
              }
            }
          }
          # The GUI writes the same state file; only persist when this tick changed something,
          # and then merge into a fresh read so concurrent rule/route edits are never clobbered.
          $afterLocks = @($state.lockedRoutes | Where-Object { $_ } | ForEach-Object {
            "$($_.key)|$($_.interfaceIndex)|$($_.metric)|$($_.lastResult)|$($_.lastError)"
          })
          $lockChanged = (($beforeLocks -join ";") -ne ($afterLocks -join ";")) -or (@($res.relocked).Count -gt 0) -or (@($res.errors).Count -gt 0)
          $changedRules = @()
          if ($refresh) { $changedRules = @($refresh.changed) }
          if ($lockChanged -or $changedRules.Count -gt 0) {
            $fresh = Read-State
            if (@($state.lockedRoutes).Count -gt 0 -and @($fresh.lockedRoutes).Count -gt 0) {
              $touched = @{}
              foreach ($l in @($state.lockedRoutes)) { if ($l) { $touched[[string]$l.key] = $l } }
              foreach ($f in @($fresh.lockedRoutes)) {
                if (-not $f) { continue }
                $src = $touched[[string]$f.key]
                if (-not $src) { continue }
                $f.interfaceIndex = $src.interfaceIndex
                $f.interfaceAlias = $src.interfaceAlias
                $f.interfaceGuid = $src.interfaceGuid
                $f.lastResult = $src.lastResult
                $f.lastError = $src.lastError
                $f.lastCheckedAt = $src.lastCheckedAt
              }
              $fresh.lockStatus = $state.lockStatus
            }
            # Refreshed domain rules are merged (and persisted) even with zero locked routes.
            foreach ($c in $changedRules) {
              $srcRule = @($state.rules) | Where-Object { $_ -and [string]$_.id -eq [string]$c.ruleId } | Select-Object -First 1
              if (-not $srcRule) { continue }
              foreach ($target in @($fresh.rules)) {
                if (-not $target -or [string]$target.id -ne [string]$c.ruleId) { continue }
                $target.applied = @($srcRule.applied)
                $target.resolvedIps = @($srcRule.resolvedIps)
                $target.lastTtl = $srcRule.lastTtl
                $target.lastResolvedAt = $srcRule.lastResolvedAt
              }
            }
            if (@($fresh.lockedRoutes).Count -gt 0 -or $changedRules.Count -gt 0) { Write-State $fresh }
          }
          foreach ($r in @($res.relocked)) {
            [Console]::Out.WriteLine((@{ type = "relocked"; destination = $r.destination; interfaceIndex = $r.interfaceIndex; nextHop = $r.nextHop; metric = $r.metric; reason = $r.reason; message = "已重新锁定 $($r.destination)"; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))
            [Console]::Out.Flush()
          }
          $nowErrorKeys = @{}
          foreach ($e in @($res.errors)) {
            $nowErrorKeys[[string]$e.key] = $true
            if (-not $lastErrors.ContainsKey([string]$e.key)) {
              [Console]::Out.WriteLine((@{ type = "error"; key = $e.key; destination = $e.destination; interfaceIndex = $e.interfaceIndex; nextHop = $e.nextHop; message = $e.message; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))
              [Console]::Out.Flush()
            }
          }
          foreach ($k in @($lastErrors.Keys)) {
            if (-not $nowErrorKeys.ContainsKey([string]$k)) {
              [Console]::Out.WriteLine((@{ type = "recovered"; key = $k; message = "锁定路由已恢复"; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))
              [Console]::Out.Flush()
            }
          }
          $lastErrors = $nowErrorKeys
          if (((Get-Date) - $lastHeartbeat).TotalSeconds -ge 30) {
            [Console]::Out.WriteLine((@{ type = "heartbeat"; ok = $res.ok; locked = @($state.lockedRoutes).Count; errors = @($res.errors).Count; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))
            [Console]::Out.Flush()
            $lastHeartbeat = Get-Date
          }
          Start-Sleep -Seconds $intervalSec
        }
      } finally {
        if ($hasHandle) { try { $mutex.ReleaseMutex() } catch {} }
        try { $mutex.Dispose() } catch {}
      }
      return
    }
    default { Fail "Unknown lock action '$Action'. Use list|add|remove|reconcile|watch." }
  }
}

function Get-DoctorReport($state, [string]$target) {
  $adapters = @(Get-AdapterList)
  $routes = @(Get-RouteList $state)
  $rules = @($state.rules)
  $default4 = $routes | Where-Object { $_.destination -eq "0.0.0.0/0" } | Sort-Object metric | Select-Object -First 1
  $default6 = $routes | Where-Object { $_.destination -eq "::/0" } | Sort-Object metric | Select-Object -First 1
  $checks = @()
  $up = @($adapters | Where-Object { $_.status -eq "Up" })
  $checks += [pscustomobject]@{ name = "网卡在线"; ok = ($up.Count -gt 0); detail = "$($up.Count) / $($adapters.Count) 张网卡在线" }
  $checks += [pscustomobject]@{ name = "IPv4 默认路由"; ok = ($null -ne $default4); detail = $(if ($default4) { "$($default4.destination) → $($default4.nextHop) (接口 $($default4.interfaceIndex), metric $($default4.metric))" } else { "未找到 IPv4 默认路由" }) }
  $checks += [pscustomobject]@{ name = "IPv6 默认路由"; ok = ($null -ne $default6); detail = $(if ($default6) { "$($default6.destination) → $($default6.nextHop) (接口 $($default6.interfaceIndex))" } else { "未找到 IPv6 默认路由" }) }
  $dnsReady = @($adapters | Where-Object { @($_.dns).Count -gt 0 }).Count
  $checks += [pscustomobject]@{ name = "DNS 配置"; ok = ($dnsReady -gt 0); detail = "$dnsReady 张网卡已配置 DNS" }
  $managedCount = @($state.managedRoutes).Count
  $checks += [pscustomobject]@{ name = "NetRoute 托管路由"; ok = $true; detail = "$managedCount 条路由由 NetRoute 创建" }
  $enabledRules = @($rules | Where-Object { $_.enabled }).Count
  $checks += [pscustomobject]@{ name = "绑定规则"; ok = $true; detail = "$enabledRules 条规则启用，共 $($rules.Count) 条" }
  $lockedCount = @($state.lockedRoutes).Count
  $lockOk = $true
  $lockDetail = "$lockedCount 条路由已锁定"
  if ($state.lockStatus) {
    $lockOk = [bool]$state.lockStatus.ok
    $lockDetail = "$lockedCount 条路由已锁定；最近检查：$($state.lockStatus.message)"
  }
  $checks += [pscustomobject]@{ name = "路由锁定"; ok = $lockOk; detail = $lockDetail }
  $resolved = $null
  if (-not [string]::IsNullOrWhiteSpace($target)) {
    $addr = $null
    if (-not [System.Net.IPAddress]::TryParse($target, [ref]$addr)) { Fail "Invalid target IP: $target" }
    try {
      $found = @(Find-NetRoute -IPAddress $target -ErrorAction Stop) | Select-Object -First 1
      if ($found) {
        $resolved = [pscustomobject]@{
          target           = $target
          interfaceIndex   = [int]$found.InterfaceIndex
          interfaceAlias   = (Get-AdapterAlias ([int]$found.InterfaceIndex))
          nextHop          = [string]$found.NextHop
          destinationPrefix = [string]$found.DestinationPrefix
          routeMetric      = [int]$found.RouteMetric
          protocol         = [string]$found.Protocol
        }
      }
    } catch {
      $resolved = [pscustomobject]@{ target = $target; error = $_.Exception.Message }
    }
  }
  return [pscustomobject]@{
    generatedAt = (Get-Date).ToString("o")
    admin       = (Test-Admin)
    adapterCount = $adapters.Count
    upCount     = $up.Count
    routeCount  = $routes.Count
    ruleCount   = $rules.Count
    default4    = $default4
    default6    = $default6
    lockedCount = $lockedCount
    lockStatus  = $state.lockStatus
    checks      = $checks
    resolved    = $resolved
  }
}

function Cmd-Diagnose {
  $state = Read-State
  Emit @{ ok = $true; report = (Get-DoctorReport $state $Target) }
}

function Cmd-Snapshot {
  # One process gathers everything the GUI's refresh needs (it previously paid 7).
  $state = Read-State
  Emit @{ ok = $true; snapshot = @{
    adapters    = (Get-AdapterList)
    routes      = (Get-RouteList $state)
    rules       = @($state.rules)
    conflicts   = (Get-RuleConflicts $state)
    locked      = @($state.lockedRoutes)
    lockStatus  = $state.lockStatus
    audit       = @(Read-Audit 50)
    routeHistory = @($state.routeHistory)
    report      = (Get-DoctorReport $state $null)
  } }
}

# ---------- persistent host ----------
# `-Command serve` keeps one PowerShell alive for the GUI: each stdin line is a JSON request
# `{"id":<number>,"params":{...}}`, each stdout line a JSON reply `{"id":<number>,"text"|"error"}`.
# The CIM modules are imported once, so one call costs tens of ms instead of a ~1 s process start.
function Write-ServeLine($payload) {
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}

function Cmd-Serve {
  $text = Get-Content -LiteralPath $PSCommandPath -Raw -Encoding UTF8
  $text = $text.TrimStart([char]0xFEFF)
  $core = [scriptblock]::Create($text)
  $global:__nrServe = $true
  $global:__nrServeFail = $null
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $requestId = $null
    try {
      $request = $line | ConvertFrom-Json
      $requestId = $request.id
      $params = @{}
      if ($request.params) {
        foreach ($prop in $request.params.PSObject.Properties) { $params[$prop.Name] = $prop.Value }
      }
      $params["Json"] = $true
      $global:__nrServeFail = $null
      $output = @(& $core @params)
      if ($global:__nrServeFail) {
        # Fail threw instead of printing: forward its {ok:false,error} payload as the error.
        Write-ServeLine @{ id = $requestId; error = [string]$global:__nrServeFail }
        continue
      }
      # Emit writes exactly one JSON string; keep the last non-empty item in case
      # anything else leaked into the output stream.
      $emitted = ""
      foreach ($item in $output) { if ($null -ne $item -and ([string]$item).Trim() -ne "") { $emitted = [string]$item } }
      Write-ServeLine @{ id = $requestId; text = $emitted }
    } catch {
      $message = $_.Exception.Message
      if ($message.StartsWith("NR_FAIL:")) { $message = $message.Substring(8) }
      Write-ServeLine @{ id = $requestId; error = $message }
    }
  }
}

function Cmd-Nettest {
  $act = $Action.ToLowerInvariant()
  if ([string]::IsNullOrWhiteSpace($Target)) { Fail "-Target is required." }
  switch ($act) {
    "ping" {
      $pings = @()
      try { $pings = @(Test-Connection -ComputerName $Target -Count 4 -ErrorAction SilentlyContinue) } catch {}
      $times = @()
      foreach ($p in $pings) { if ($null -ne $p.ResponseTime) { $times += [int]$p.ResponseTime } }
      $success = ($times.Count -gt 0)
      $summary = if ($success) {
        $avg = [Math]::Round((($times | Measure-Object -Average).Average), 1)
        $min = ($times | Measure-Object -Minimum).Minimum
        $max = ($times | Measure-Object -Maximum).Maximum
        "4 个包收到 $($times.Count) 个，延迟 min ${min}ms / avg ${avg}ms / max ${max}ms"
      } else { "4 个包全部丢失或目标不可达" }
      Emit @{ ok = $true; result = [pscustomobject]@{ kind = "ping"; target = $Target; success = $success; summary = $summary; lines = @(); records = @() } }
      return
    }
    "port" {
      $portNum = 0
      if (-not [int]::TryParse($Port, [ref]$portNum) -or $portNum -lt 1 -or $portNum -gt 65535) { Fail "-Port must be 1-65535." }
      $open = $false
      try { $open = [bool](Test-NetConnection -ComputerName $Target -Port $portNum -InformationLevel Quiet -WarningAction SilentlyContinue -ErrorAction Stop) } catch {}
      $summary = if ($open) { "${Target}:${portNum} 可连接（TCP 开放）" } else { "${Target}:${portNum} 连接失败（关闭或被过滤）" }
      Emit @{ ok = $true; result = [pscustomobject]@{ kind = "port"; target = $Target; port = $portNum; success = $open; summary = $summary; lines = @(); records = @() } }
      return
    }
    "dns" {
      $records = @()
      try {
        foreach ($rec in @(Resolve-DnsName -Name $Target -ErrorAction Stop)) {
          $ip = $null
          if ($rec.IPAddress) { $ip = [string]$rec.IPAddress } elseif ($rec.IP4Address) { $ip = [string]$rec.IP4Address } elseif ($rec.IP6Address) { $ip = [string]$rec.IP6Address }
          if ($ip) {
            $ttl = 0; try { if ($null -ne $rec.TTL) { $ttl = [int]$rec.TTL } } catch {}
            $records += [pscustomobject]@{ type = $(if ($ip -match ":") { "AAAA" } else { "A" }); value = $ip; ttl = $ttl }
          }
        }
      } catch {}
      $success = ($records.Count -gt 0)
      $summary = if ($success) { "解析到 $($records.Count) 条 A/AAAA 记录" } else { "未解析到 A/AAAA 记录" }
      Emit @{ ok = $true; result = [pscustomobject]@{ kind = "dns"; target = $Target; success = $success; summary = $summary; lines = @(); records = @($records) } }
      return
    }
    "traceroute" {
      $lines = @()
      try {
        $out = & tracert.exe -d -h 15 -w 1000 $Target 2>&1
        foreach ($line in @($out)) { if ($null -ne $line) { $lines += [string]$line } }
      } catch {
        try {
          $out = & tracert.exe -d -h 15 -w 1000 $Target 2>&1
          foreach ($line in @($out)) { if ($null -ne $line) { $lines += [string]$line } }
        } catch {}
      }
      Emit @{ ok = $true; result = [pscustomobject]@{ kind = "traceroute"; target = $Target; success = ($lines.Count -gt 0); summary = "traceroute 完成，共 $($lines.Count) 行"; lines = @($lines); records = @() } }
      return
    }
    default { Fail "Unknown nettest action '$Action'. Use ping|port|dns|traceroute." }
  }
}

function Cmd-Audit {
  $items = @(Read-Audit $Limit)
  Emit @{ ok = $true; audit = $items }
}

function Cmd-Selftest {
  $results = New-Object System.Collections.ArrayList
  function Check([string]$name, [scriptblock]$body) {
    try {
      $detail = & $body
      [void]$results.Add([pscustomobject]@{ name = $name; passed = $true; detail = [string]$detail })
    } catch {
      [void]$results.Add([pscustomobject]@{ name = $name; passed = $false; detail = [string]$_.Exception.Message })
    }
  }
  Check "cidr-prefix" { $v = ConvertTo-Cidr "10.20.0.0/16"; if ($v -ne "10.20.0.0/16") { throw "got $v" }; $v }
  Check "cidr-dotted-mask" { $v = ConvertTo-Cidr "10.20.0.0/255.255.0.0"; if ($v -ne "10.20.0.0/16") { throw "got $v" }; $v }
  Check "cidr-space-mask" { $v = ConvertTo-Cidr "10.20.0.0 255.255.0.0"; if ($v -ne "10.20.0.0/16") { throw "got $v" }; $v }
  Check "cidr-extra-spaces" { $v = ConvertTo-Cidr " 10.20.0.0 / 16 "; if ($v -ne "10.20.0.0/16") { throw "got $v" }; $v }
  Check "cidr-host" { $v = ConvertTo-Cidr "10.20.5.9/32"; if ($v -ne "10.20.5.9/32") { throw "got $v" }; $v }
  Check "cidr-ipv6" { $v = ConvertTo-Cidr "fd00::/64"; if ($v -ne "fd00::/64") { throw "got $v" }; $v }
  Check "ipv4-mask-0" { $v = Get-IPv4Mask 0; if ($v -ne "0.0.0.0") { throw "got $v" }; $v }
  Check "ipv4-mask-8" { $v = Get-IPv4Mask 8; if ($v -ne "255.0.0.0") { throw "got $v" }; $v }
  Check "ipv4-mask-16" { $v = Get-IPv4Mask 16; if ($v -ne "255.255.0.0") { throw "got $v" }; $v }
  Check "ipv4-mask-24" { $v = Get-IPv4Mask 24; if ($v -ne "255.255.255.0") { throw "got $v" }; $v }
  Check "ipv4-mask-32" { $v = Get-IPv4Mask 32; if ($v -ne "255.255.255.255") { throw "got $v" }; $v }
  Check "mask-to-prefix-valid" { $v = Convert-IPv4MaskToPrefix "255.255.255.128"; if ($v -ne 25) { throw "got $v" }; $v }
  Check "mask-to-prefix-zero" { $v = Convert-IPv4MaskToPrefix "0.0.0.0"; if ($v -ne 0) { throw "got $v" }; $v }
  Check "mask-to-prefix-invalid" { $v = Convert-IPv4MaskToPrefix "255.0.255.0"; if ($v -ne -1) { throw "got $v" }; $v }
  Check "ipv4-uint" { $v = Convert-IPv4ToUInt "192.168.1.1"; if ($v -ne 3232235777) { throw "got $v" }; $v }
  Check "ipv4-uint-max" { $v = Convert-IPv4ToUInt "255.255.255.255"; if ($v -ne 4294967295) { throw "got $v" }; $v }
  Check "conflict-cidr-overlap" {
    $s = [pscustomobject]@{ rules = @(
      [pscustomobject]@{ id = "a"; matchType = "cidr"; match = "10.20.0.0/16" },
      [pscustomobject]@{ id = "b"; matchType = "cidr"; match = "10.20.5.0/24" },
      [pscustomobject]@{ id = "c"; matchType = "cidr"; match = "172.16.0.0/16" }
    ) }
    $c = @(Get-RuleConflicts $s); if ($c.Count -ne 1) { throw "expected 1 conflict, got $($c.Count)" }; $c[0].reason
  }
  Check "conflict-domain-duplicate" {
    $s = [pscustomobject]@{ rules = @(
      [pscustomobject]@{ id = "a"; matchType = "domain"; match = "api.openai.com" },
      [pscustomobject]@{ id = "b"; matchType = "domain"; match = "API.openai.com" }
    ) }
    $c = @(Get-RuleConflicts $s); if ($c.Count -ne 1) { throw "expected 1 conflict, got $($c.Count)" }; $c[0].reason
  }
  Check "conflict-cidr-zero-prefix" {
    $s = [pscustomobject]@{ rules = @(
      [pscustomobject]@{ id = "a"; matchType = "cidr"; match = "0.0.0.0/0" },
      [pscustomobject]@{ id = "b"; matchType = "cidr"; match = "10.0.0.0/8" }
    ) }
    $c = @(Get-RuleConflicts $s); if ($c.Count -ne 1) { throw "expected 1 conflict, got $($c.Count)" }; $c[0].reason
  }
  Check "conflict-cidr-adjacent" {
    $s = [pscustomobject]@{ rules = @(
      [pscustomobject]@{ id = "a"; matchType = "cidr"; match = "10.20.0.0/16" },
      [pscustomobject]@{ id = "b"; matchType = "cidr"; match = "10.21.0.0/16" }
    ) }
    $c = @(Get-RuleConflicts $s); if ($c.Count -ne 0) { throw "expected 0 conflicts, got $($c.Count)" }; "0 conflicts"
  }
  Check "conflict-ipv6-same" {
    $s = [pscustomobject]@{ rules = @(
      [pscustomobject]@{ id = "a"; matchType = "cidr"; match = "fd00::/64" },
      [pscustomobject]@{ id = "b"; matchType = "cidr"; match = "fd00::/64" }
    ) }
    $c = @(Get-RuleConflicts $s); if ($c.Count -ne 1) { throw "expected 1 conflict, got $($c.Count)" }; $c[0].reason
  }
  Check "conflict-mixed-types-none" {
    $s = [pscustomobject]@{ rules = @(
      [pscustomobject]@{ id = "a"; matchType = "cidr"; match = "10.20.0.0/16" },
      [pscustomobject]@{ id = "b"; matchType = "domain"; match = "api.openai.com" }
    ) }
    $c = @(Get-RuleConflicts $s); if ($c.Count -ne 0) { throw "expected 0 conflicts, got $($c.Count)" }; "0 conflicts"
  }
  Check "conflict-multiple" {
    $s = [pscustomobject]@{ rules = @(
      [pscustomobject]@{ id = "a"; matchType = "cidr"; match = "10.20.0.0/16" },
      [pscustomobject]@{ id = "b"; matchType = "cidr"; match = "10.20.5.0/24" },
      [pscustomobject]@{ id = "c"; matchType = "cidr"; match = "10.20.9.0/24" }
    ) }
    $c = @(Get-RuleConflicts $s); if ($c.Count -ne 2) { throw "expected 2 conflicts, got $($c.Count)" }; "$($c.Count) conflicts"
  }
  $failed = @($results | Where-Object { -not $_.passed }).Count
  Emit @{ ok = $true; success = ($failed -eq 0); total = $results.Count; passed = ($results.Count - $failed); failed = $failed; tests = @($results) }
  if ($failed -gt 0) { exit 1 }
}

function Cmd-Smoke {
  $checks = @()
  try {
    $adapters = @(Get-AdapterList)
    $checks += [pscustomobject]@{ name = "adapters"; ok = ($adapters.Count -gt 0); detail = "$($adapters.Count) adapters" }
  } catch { $checks += [pscustomobject]@{ name = "adapters"; ok = $false; detail = $_.Exception.Message } }
  try {
    $state = Read-State
    $routes = @(Get-RouteList $state)
    $checks += [pscustomobject]@{ name = "routes"; ok = ($routes.Count -gt 0); detail = "$($routes.Count) routes" }
    $defaults = @($routes | Where-Object { $_.destination -eq "0.0.0.0/0" })
    $checks += [pscustomobject]@{ name = "default-route"; ok = ($defaults.Count -gt 0); detail = "$($defaults.Count) IPv4 default routes" }
    $checks += [pscustomobject]@{ name = "lock-list"; ok = $true; detail = "$(@($state.lockedRoutes).Count) locked" }
  } catch { $checks += [pscustomobject]@{ name = "routes"; ok = $false; detail = $_.Exception.Message } }
  try {
    $audit = @(Read-Audit 5)
    $checks += [pscustomobject]@{ name = "audit"; ok = $true; detail = "$($audit.Count) entries" }
  } catch { $checks += [pscustomobject]@{ name = "audit"; ok = $false; detail = $_.Exception.Message } }
  try {
    $p = @(Test-Connection -ComputerName "127.0.0.1" -Count 1 -ErrorAction Stop)
    $checks += [pscustomobject]@{ name = "ping-loopback"; ok = ($p.Count -gt 0); detail = "loopback reply $($p.Count)" }
  } catch { $checks += [pscustomobject]@{ name = "ping-loopback"; ok = $false; detail = $_.Exception.Message } }
  $failed = @($checks | Where-Object { -not $_.ok }).Count
  Emit @{ ok = $true; success = ($failed -eq 0); checks = @($checks) }
  if ($failed -gt 0) { exit 1 }
}

# ---------- dispatch ----------
if ([string]::IsNullOrWhiteSpace($Command)) {
  Fail "Command is required: adapters | routes | rules | lock | nettest | audit | diagnose | snapshot | selftest | smoke | serve"
}

switch ($Command.ToLowerInvariant()) {
  "adapters" { Cmd-Adapters }
  "routes"   { Cmd-Routes }
  "rules"    { Cmd-Rules }
  "lock"     { Cmd-Lock }
  "nettest"  { Cmd-Nettest }
  "audit"    { Cmd-Audit }
  "diagnose" { Cmd-Diagnose }
  "snapshot" { Cmd-Snapshot }
  "serve"    { Cmd-Serve }
  "selftest" { Cmd-Selftest }
  "smoke"    { Cmd-Smoke }
  default    { Fail "Unknown command '$Command'. Use adapters | routes | rules | lock | nettest | audit | diagnose | snapshot | selftest | smoke | serve." }
}
