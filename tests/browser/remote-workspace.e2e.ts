import { expect, test } from "@playwright/test";

const first = "11111111-1111-4111-8111-111111111111";
const second = "22222222-2222-4222-8222-222222222222";

const section = (title: string, columns: string[], rows: string[][], state = rows.length ? "ready" : "empty", message: string | null = null) => ({ title, columns, rows, state, message, truncated: false });
const reports = {
  overview: { overview: { os: "Debian GNU/Linux 12", architecture: "x86_64", memoryTotal: 8589934592, memoryAvailable: 4294967296, cpuTotal: 1000, cpuIdle: 800 }, sections: [section("Filesystems", ["Filesystem", "Total KiB", "Used KiB", "Available KiB", "Used", "Mount"], [["/dev/vda1", "104857600", "41943040", "62914560", "40%", "/"]]), section("Failed services", ["Service", "Loaded", "State", "Detail", "Description"], [])] },
  docker: { overview: null, sections: [section("Containers", ["ID", "Name", "Image", "Status", "Ports"], Array.from({ length: 30 }, (_, index) => [index.toString(16).padStart(64, "a"), `web-${String(index).padStart(2, "0")}`, "nginx:stable", index === 29 ? "Exited (0)" : "Up 2 hours", index === 29 ? "" : "0.0.0.0:8080->80/tcp"])), section("Compose projects", ["Project", "Status", "Configuration"], [["website", "running(2)", "/srv/compose.yml"]]), section("Volumes", ["Name", "Driver", "Scope"], [["app-data", "local", "local"]])] },
  services: { overview: null, sections: [section("Service state", ["Service", "Loaded", "State", "Detail", "Description"], [["app.service", "loaded", "active", "running", "Application worker"]]), section("Boot enablement", ["Service", "Boot state", "Preset"], [["app.service", "enabled", "enabled"]])] },
  storage: { overview: null, sections: [section("Filesystems", ["Filesystem", "Total KiB", "Used KiB", "Available KiB", "Used", "Mount"], [["/dev/vda1", "104857600", "41943040", "62914560", "40%", "/"]]), section("Mount boundaries", ["Mount", "Source", "Filesystem", "Options"], [["/srv/data", "/dev/vdb1", "ext4", "rw"]]), section("Block devices", ["Device", "Type", "Size bytes", "Filesystem", "Mounts"], [["vda1", "part", "107374182400", "ext4", "/"]])] },
  firewall: { overview: null, sections: [section("Firewall rules", ["Rule", "Destination", "Action", "Source"], [["1", "22/tcp", "ALLOW IN", "Anywhere"]], "ready", "UFW is active.")] },
  software: { overview: null, sections: [section("Packages", ["Package", "Version", "State"], [["git", "2.39.5", "installed"]]), section("Detected software", ["Software", "Executable"], [["git", "/usr/bin/git"]])] },
  processes: { overview: null, sections: [section("Processes", ["PID", "Parent PID", "User", "CPU %", "Memory %", "RSS KiB", "Elapsed", "Process"], [["100", "1", "app", "2.1", "1.0", "1024", "01:00", "worker"], ["200", "1", "app", "21.5", "2.0", "2048", "02:00", "server"]])] },
  proxy: { overview: null, sections: [section("Proxy service ownership", ["Service", "State", "Boot state", "Configuration"], [["nginx.service", "active", "enabled", "/etc/nginx/nginx.conf"]])] },
  network: { overview: null, sections: [section("Network counters", ["Interface", "Received bytes", "Sent bytes"], [["eth0", "1048576", "2097152"]])] },
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ first, second, reports }) => {
    const profiles: any[] = [
      { id: first, revision: "a", name: "Fixture Alpha", host: "alpha.invalid", username: "tester", port: 22 },
      { id: second, revision: "b", name: "Fixture Beta", host: "beta.invalid", username: "tester", port: 2222 },
    ];
    if (localStorage.getItem("__fixture_root_profile")) profiles.push({ id: "44444444-4444-4444-8444-444444444444", revision: "r", name: "Root Fixture", host: "alpha.invalid", username: "root", port: 22 });
    if (!localStorage.getItem("vps-pilot:sample-workspace:v1")) localStorage.setItem("vps-pilot:sample-workspace:v1", JSON.stringify({ version: 1, openServerIds: [`remote:${first}`, `remote:${second}`], activeServerId: `remote:${first}`, servers: {} }));
    const calls: { cmd: string; profileId?: string; intervalSeconds?: number }[] = [];
    const forwards = new Map<string, any>(JSON.parse(localStorage.getItem("__fixture_forwards") ?? "[]").map((entry: any) => [entry.id, { ...entry, active: false }]));
    const saveForwards = () => localStorage.setItem("__fixture_forwards", JSON.stringify(Array.from(forwards.values())));
    const streams = new Map<string, { output: { onmessage: (value: unknown) => void }; sequence: number; timer?: ReturnType<typeof setInterval>; pending?: boolean }>();
    const remoteFiles=new Map(profiles.flatMap(profile=>[
      [`${profile.id}:/home/tester/app.yaml`,{content:"port: 3000\r\n",revision:"1"}],
      [`${profile.id}:/home/tester/notes.txt`,{content:"fixture notes\n",revision:"1"}],
    ]));
    const fileReviews=new Map<string,any>();
    const directories=new Set(profiles.flatMap(p=>["/home/tester/assets","/home/tester/.config"].map(path=>p.id+":"+path)));
    for(const p of profiles)remoteFiles.set(p.id+":/home/tester/.env",{content:"fixture-only",revision:"1"});
    const storedSetupKeys=()=>{try{const value=JSON.parse(localStorage.getItem("__fixture_setup_keys")??"[]");return Array.isArray(value)?value:[];}catch{return [];}};
    const saveSetupKeys=(keys:any[])=>localStorage.setItem("__fixture_setup_keys",JSON.stringify(keys));
    const fixtureKeyFiles=()=>{try{const value=JSON.parse(localStorage.getItem("__fixture_setup_key_files")??"[]");return Array.isArray(value)?value.filter((item:any)=>typeof item==="string"):[];}catch{return [];}};
    const saveFixtureKeyFiles=(names:string[])=>localStorage.setItem("__fixture_setup_key_files",JSON.stringify([...new Set(names)]));
    const validKeyName=(name:any)=>typeof name==="string"&&/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(name)&&!name.toLowerCase().endsWith(".pub")&&!["config","authorized_keys","known_hosts","environment"].includes(name)&&!name.startsWith("vps-pilot_");
    const occupiedKeyNames=()=>{
      const occupied=new Set<string>(fixtureKeyFiles());
      for(const key of storedSetupKeys()){
        const match=typeof key.path==="string"?key.path.match(/^\/fixture\/\.ssh\/(.+)$/):null;
        if(match)occupied.add(match[1]);
      }
      return occupied;
    };
    const keyNameResult=(name:string)=>{
      if(!validKeyName(name))return {fileName:name,available:false,message:"Use a valid key file name."};
      const occupied=occupiedKeyNames();
      if(occupied.has(name)||occupied.has(`${name}.pub`))return {fileName:name,available:false,message:"A file or folder already uses this key name. Choose a different name."};
      return {fileName:name,available:true,message:"This key name is available."};
    };
    const setupProofs=new Map<string,any>();
    const setupReviews=new Map<string,any>();
    const keyNameChecksHeld=new Map<string,{resolve:(value:any)=>void;result:()=>any}>();
    const keySelectHeld=new Map<string,{resolve:(value:any)=>void;reject:(reason:any)=>void;build:()=>any}>();
    let keySelectSequence=0;
    const savedConfigHosts:any[]=[];
    const setupAccessHeld={
      verify:new Map<string,{resolve:(value:any)=>void;reject:(reason:any)=>void;build:()=>any}>(),
      review:new Map<string,{resolve:(value:any)=>void;reject:(reason:any)=>void;build:()=>any}>(),
    };
    const documentSaveReleases:(()=>void)[]=[];
    const setupAccessMeta={proofs:0,reviews:0,saves:0,rejects:0,verifyPassphraseState:"none" as "none"|"provided",savedAliases:[] as string[],savedReviewIds:[] as string[],rejectedReviewIds:[] as string[]};
    const installReviews=new Map<string,any>();
    const adminReviews=new Map<string,any>();
    const adminProofs=new Map<string,string>();
    const installReviewHeld=new Map<string,{resolve:(value:any)=>void;reject:(reason:any)=>void;build:()=>any}>();
    let installApplyHeld:{resolve:(value:any)=>void;reject:(reason:any)=>void;finish:()=>any}|null=null;
    const setupInstallMeta={reviews:0,applies:0,rejects:0,appliedReviewIds:[] as string[],rejectedReviewIds:[] as string[]};
    const pruneInstallReviews=()=>{
      const now=Date.now();
      for(const [id,review] of installReviews) if(review.expiresAtMs<=now) installReviews.delete(id);
      while(installReviews.size>100) installReviews.delete(installReviews.keys().next().value as string);
    };
    const buildInstallReview=(args:any)=>{
      pruneInstallReviews();
      const profile=profiles.find(item=>item.id===args.profileId);
      const key=storedSetupKeys().find((item:any)=>item.keyId===args.keyId);
      if(!profile)throw "Choose a saved server.";
      if(!key)throw "Selected local key is unavailable.";
      if(!args.connectionId)throw "Connect to this server before installing a public key.";
      const alreadyPresent=Boolean((window as any).__installAlreadyPresent);
      const username=args.targetUsername??profile.username;
      const destination=`/home/${username}/.ssh/authorized_keys`;
      return {reviewId:crypto.randomUUID(),profileId:profile.id,profileRevision:profile.revision,connectionId:args.connectionId,keyId:key.keyId,keyFingerprint:(window as any).__installWrongFingerprint?"SHA256:differentInstallKey":key.fingerprint,username,host:profile.host,port:profile.port,destination,command:`python3 [fixed public-key installer] --append ${destination}`,purpose:`Add the selected public key for ${username}.`,alreadyPresent,backupPlanned:!alreadyPresent&&(window as any).__installNoBackup!==true,expiresAtMs:Date.now()+((window as any).__setupInstallExpiryMs??120000)};
    };
    const pruneSetupAccess=()=>{
      const now=Date.now();
      for(const [id,proof] of setupProofs) if(proof.expiresAtMs<=now) setupProofs.delete(id);
      for(const [id,review] of setupReviews) if(review.expiresAtMs<=now) setupReviews.delete(id);
      while(setupProofs.size>100) setupProofs.delete(setupProofs.keys().next().value as string);
      while(setupReviews.size>100) setupReviews.delete(setupReviews.keys().next().value as string);
    };
    const buildSetupProof=(args:any)=>{
      const profile=profiles.find(item=>item.id===args.profileId);
      const key=storedSetupKeys().find((item:any)=>item.keyId===args.keyId);
      if(!profile)throw "Choose a saved server.";
      if(!key)throw "Selected local key is unavailable.";
      return {proofId:crypto.randomUUID(),profileId:profile.id,profileRevision:profile.revision,connectionId:args.connectionId,keyId:key.keyId,keyFingerprint:(window as any).__setupWrongFingerprint?"SHA256:differentFixtureKey":key.fingerprint,keyLocation:key.location??"ssh",host:profile.host,username:args.username,port:args.port,expiresAtMs:Date.now()+((window as any).__setupAccessExpiryMs??120000)};
    };
    const buildSetupReview=(args:any)=>{
      pruneSetupAccess();
      const proof=setupProofs.get(args.proofId);
      if(!proof)throw "Key login proof expired or is unavailable. Verify key login again.";
      if(proof.expiresAtMs<=Date.now())throw "Key login proof expired. Verify key login again.";
      if(!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(args.alias))throw "Use an SSH alias of 1 to 64 ASCII letters, numbers, dots, underscores or hyphens, not starting with a hyphen.";
      const begin=`# vps-pilot:begin ${proof.profileId}`;
      const end=`# vps-pilot:end ${proof.profileId}`;
      const selectedKey=storedSetupKeys().find((item:any)=>item.keyId===proof.keyId);
      const rawIdentity=typeof selectedKey?.path==="string"?selectedKey.path:`/fixture/.ssh/vps-pilot_${proof.keyId}`;
      const standard=rawIdentity.match(/^\/fixture\/\.ssh\/(.+)$/);
      const displayIdentity=standard?`~/.ssh/${standard[1]}`:rawIdentity;
      const identityFile=/[\s"]/g.test(displayIdentity)?`"${displayIdentity.replace(/\\/g,"\\\\").replace(/"/g,'\\"')}"`:displayIdentity;
      return {reviewId:crypto.randomUUID(),proofId:proof.proofId,profileId:proof.profileId,alias:args.alias,entry:`${begin}\nHost ${args.alias}\n    HostName ${proof.host}\n    User ${proof.username}\n    Port ${proof.port}\n    IdentityFile ${identityFile}\n    IdentitiesOnly yes\n    PreferredAuthentications publickey\nHost *\n${end}\n`,destination:"~/.ssh/config",mode:"create",backup:true,host:proof.host,username:proof.username,port:proof.port,keyFingerprint:proof.keyFingerprint,expiresAtMs:Math.min(proof.expiresAtMs,Date.now()+120000)};
    };
    const operationReviews=new Map<string,any>();
    let pendingOperation:((value:any)=>void)|null=null;
    let webState="running";
    const managementPlans=new Map<string,any>();
    let cleanupRemoved=false;
    const managementSnapshot=()=>({
      engine:{id:"fixture-engine-id",version:"29.0"},observedAt:1793400000,buildCache:"Exact cache evidence is unavailable",
      images:[{kind:"image",id:"sha256:"+"d".repeat(64),name:"dangling-fixture",bytes:1048576,references:[],reason:"",eligible:true,fingerprint:"image1"}],
      volumes:[{kind:"volume",id:"database-data",name:"database-data",bytes:null,references:["db"],reason:"Persistent data is always protected",eligible:false,fingerprint:"volume1",driver:"local"}],
      networks:[],
      cleanup:[...(!cleanupRemoved?[{kind:"image",id:"sha256:"+"d".repeat(64),name:"dangling-fixture",bytes:1048576,references:[],reason:"",eligible:true,fingerprint:"image1"}]:[]),
      {kind:"image",id:"sha256:"+"e".repeat(64),name:"rollback-image",bytes:2097152,references:[],reason:"Retained for application rollback",eligible:false,fingerprint:"held"},
      ...((window as any).__twoCleanup?[{kind:"network",id:"n".repeat(64),name:"old-network",bytes:null,references:[],reason:"",eligible:true,fingerprint:"network"}]:[]),
      {kind:"volume",id:"database-data",name:"database-data",bytes:null,references:["db"],reason:"Persistent data is always protected",eligible:false,fingerprint:"volume1"}]
    });
    let next = 0;
    const configurationKey = (args: {profileId?: string; connectionId?: string; operationId?: string}) => `${args.operationId}|${args.profileId}|${args.connectionId}`;
    const heldConfiguration = new Map<string, {resolve:(value:any)=>void; reject:(reason:any)=>void}>();
    const heldConfigurationCancels = new Map<string, {resolve:()=>void}>();
    const configurationEvidence = (profileId: string, connectionId: string) => {
      const evidence=(id:string,title:string,values:Record<string,string>,state="ready",message:string|null=null)=>({id,title,values,state,message});
      return {profileId,connectionId,observedAt:Date.now(),snapshotId:crypto.randomUUID(),sections:[
        evidence("system","System",{"Operating system":profileId===first?"Debian GNU/Linux 12":"Ubuntu 24.04",Hostname:"fixture-host",Timezone:"UTC","Cached updates":"5 updates (cached; not a current update check)","Update cache timestamp":"2026-10-30 00:00:00 UTC","Runtime provenance":"Unknown"}),
        evidence("essentials","Essential software",{git:"/usr/bin/git","git package":"git 2.39.5 (installed)","git ownership":"git: /usr/bin/git",curl:"Not found","Running status":"Installation does not prove a process is running or in use",attention:"true"},"ready","Executable presence does not establish package ownership, version or trust."),
        evidence("resources","System resources",{"Memory total":"8388608 KiB","Swap total":"0 KiB"}),
        evidence("security","Security",{"Fail2ban installed":"Installed","fail2ban.service ActiveState":"active","Fail2ban jail count":"2","apt-daily-upgrade.timer ActiveState":"active","Automatic update configuration":"1 (observed setting, not proof of execution)"},"partial","Installation alone does not establish protection."),
        evidence("docker","Docker",{CLI:"/usr/bin/docker","CLI version":"Docker fixture"}),
        evidence("ssh","Users and SSH",{"Current user":"tester","Current server port":"22",passwordauthentication:"no",pubkeyauthentication:"yes","Key authentication":"Not independently verified","ssh.socket ActiveState":"active","Local account 1":"tester · UID 1000 · sudo group (privileges not verified)","Local accounts coverage":"Local metadata only; network accounts not enumerated","Authorized key 1":"ssh-ed25519 · SHA256:fixturePublicFingerprint · Restricted options present (values hidden)","Authorized key source":"Authenticated account standard file; daemon source not verified"},"partial","Default invocation only; runtime flags may differ."),
        evidence("firewall","Firewall",{Status:"active","Default policies":"deny (incoming), allow (outgoing)","Rule 1":"22/tcp ALLOW IN Anywhere","Rule 2":"22/tcp (v6) ALLOW IN Anywhere (v6)","Cloud firewall":"Unknown"}),
        evidence("listeners","Listening sockets",{"Socket 1":"tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:*"},"ready","Listeners do not prove public reachability."),
      ]};
    };
    const configurationSnapshots = new Map<string, any>();
    const configurationReviews = new Map<string, any>();
    const heldConfigurationReviews = new Map<string, {resolve:(value:any)=>void; reject:(reason:any)=>void; record:any}>();
    const configurationProfileRevision = (profileId: string) => profiles.find(profile => profile.id === profileId)?.revision ?? "";
    const configurationReviewTitles: Record<string,string> = {system:"System",ssh:"Users and SSH",security:"Security",essentials:"Essential software",docker:"Docker",resources:"Resources"};
    const configurationReviewNext: Record<string,string> = {system:"Review operating-system and update evidence directly before making changes.",ssh:"Verify key and runtime-policy behavior independently before treating SSH access as hardened.",security:"Verify firewall recovery and security service behavior independently before making changes.",essentials:"Confirm package ownership and fresh update candidates independently.",docker:"Review existing workloads and their dependencies in the Docker workspace.",resources:"Treat resource capacity as advisory context only; no capacity guarantee is implied."};
    const configurationReviewOrder = ["system","ssh","security","essentials","docker","resources"];
    const configurationReviewItems = (snapshot: any, selected: string[]) => configurationReviewOrder.filter(id => selected.includes(id)).map(id => {
      const section = snapshot.sections.find((item: any) => item.id === id);
      const evidenceState = section?.state ?? "unavailable";
      const blockers = ["Execution unavailable: validated backups, approvals and independent recovery are not implemented for this workflow."];
      if (evidenceState !== "ready") blockers.push(evidenceState === "partial" ? `Evidence for ${configurationReviewTitles[id]} is incomplete; verify the remaining items directly on the server.` : `Evidence for ${configurationReviewTitles[id]} is unavailable; verify it directly on the server.`);
      return {id,title:configurationReviewTitles[id],evidenceState,blockers,nextStep:configurationReviewNext[id]};
    });
    const configurationStoreSnapshot = (snapshot: any) => {
      configurationSnapshots.set(snapshot.profileId,{...snapshot,profileRevision:configurationProfileRevision(snapshot.profileId),collectedAt:Date.now()});
    };
    const configurationPrune = (now: number) => {
      for(const [id, record] of configurationReviews) if(now-record.created > 120000) configurationReviews.delete(id);
      for(const [profileId, snapshot] of configurationSnapshots) if(now-snapshot.collectedAt > 300000) configurationSnapshots.delete(profileId);
    };
    const configurationReviewResponse = (record: any) => ({id:record.id,profileId:record.profileId,connectionId:record.connectionId,profileRevision:record.profileRevision,snapshotId:record.snapshotId,observedAt:record.observedAt,expiresAt:record.expiresAt,canExecute:false,items:record.items});
    Object.assign(window, {
      isTauri: true,
      __calls: calls,
      __fixtureRemoteFiles:remoteFiles,
      __configurationHeld: {
        keys: () => [...heldConfiguration.keys()],
        release: (profileId: string, connectionId: string, operationId: string) => {
          const key = `${operationId}|${profileId}|${connectionId}`;
          const held = heldConfiguration.get(key);
          if (!held) return false;
          heldConfiguration.delete(key);
          const snapshot = configurationEvidence(profileId, connectionId);
          configurationStoreSnapshot(snapshot);
          held.resolve(snapshot);
          return true;
        },
        releaseReview: (profileId: string) => {
          const held = heldConfigurationReviews.get(profileId);
          if (!held) return false;
          heldConfigurationReviews.delete(profileId);
          held.resolve(configurationReviewResponse(held.record));
          return true;
        },
        releaseCancel: (profileId: string, connectionId: string, operationId: string) => {
          const key = `${operationId}|${profileId}|${connectionId}`;
          const cancel = heldConfigurationCancels.get(key);
          if (!cancel) return false;
          heldConfigurationCancels.delete(key);
          const held = heldConfiguration.get(key);
          if (held) {
            heldConfiguration.delete(key);
            held.reject("Inspection canceled.");
          }
          cancel.resolve();
          return true;
        },
      },
      __setupAccess: {
        verifyHeld: () => [...setupAccessHeld.verify.keys()],
        releaseVerify: (keyId?: string) => {
          const id = keyId ?? [...setupAccessHeld.verify.keys()][0];
          if (!id) return false;
          const held = setupAccessHeld.verify.get(id);
          if (!held) return false;
          setupAccessHeld.verify.delete(id);
          try {
            held.resolve(held.build());
          } catch (error) {
            held.reject(error);
          }
          return true;
        },
        reviewHeld: () => [...setupAccessHeld.review.keys()],
        releaseReview: (proofId?: string) => {
          const id = proofId ?? [...setupAccessHeld.review.keys()][0];
          if (!id) return false;
          const held = setupAccessHeld.review.get(id);
          if (!held) return false;
          setupAccessHeld.review.delete(id);
          try {
            held.resolve(held.build());
          } catch (error) {
            held.reject(error);
          }
          return true;
        },
        meta: setupAccessMeta,
        proofs: () => [...setupProofs.values()].map(proof=>({...proof})),
        reviews: () => [...setupReviews.values()].map(review=>({...review})),
      },
      __setupKeys: {
        nameChecksHeld: () => [...keyNameChecksHeld.keys()],
        releaseNameCheck: (fileName?: string) => {
          const id = fileName ?? [...keyNameChecksHeld.keys()][0];
          if (id === undefined) return false;
          const held = keyNameChecksHeld.get(id);
          if (!held) return false;
          keyNameChecksHeld.delete(id);
          held.resolve(held.result());
          return true;
        },
        selectHeld: () => [...keySelectHeld.keys()],
        releaseSelect: () => {
          const id = [...keySelectHeld.keys()][0];
          if (id === undefined) return false;
          const held = keySelectHeld.get(id);
          if (!held) return false;
          keySelectHeld.delete(id);
          try {
            held.resolve(held.build());
          } catch (error) {
            held.reject(error);
          }
          return true;
        },
        keys: () => storedSetupKeys().map((key:any)=>({...key})),
        files: () => fixtureKeyFiles(),
      },
      __setupInstall: {
        reviewHeld: () => [...installReviewHeld.keys()],
        releaseReview: () => {
          const id = [...installReviewHeld.keys()][0];
          if (id === undefined) return false;
          const held = installReviewHeld.get(id);
          if (!held) return false;
          installReviewHeld.delete(id);
          try {
            held.resolve(held.build());
          } catch (error) {
            held.reject(error);
          }
          return true;
        },
        applyHeld: () => Boolean(installApplyHeld),
        releaseApply: () => {
          const held = installApplyHeld;
          if (!held) return false;
          installApplyHeld = null;
          try {
            held.resolve(held.finish());
          } catch (error) {
            held.reject(error);
          }
          return true;
        },
        failApply: () => {
          const held = installApplyHeld;
          if (!held) return false;
          installApplyHeld = null;
          held.reject("Fixture key installation failed.");
          return true;
        },
        meta: setupInstallMeta,
        reviews: () => [...installReviews.values()].map(review=>({...review})),
      },
      __documentSaves: {
        held: () => documentSaveReleases.length,
        release: () => {
          const release = documentSaveReleases.shift();
          if (!release) return false;
          release();
          return true;
        },
        releaseAll: () => {
          let released = 0;
          while (documentSaveReleases.length) {
            documentSaveReleases.shift()?.();
            released += 1;
          }
          return released;
        },
      },
      __TAURI_INTERNALS__: {
        transformCallback: () => ++next,
        unregisterCallback: () => {},
        invoke: async (cmd: string, args: Record<string, any> = {}) => {
          // No credentials or user terminal input are retained by the mock.
          calls.push({ cmd, profileId: args.profileId, ...(cmd.startsWith("ssh_applications_")&&args.source?{profileId:args.source.profileId}:{}), ...(cmd==="app_save_document"?{key:args.key}:{}), ...(cmd.startsWith("app_setup_key")?{...(typeof args.fileName==="string"?{fileName:args.fileName}:{}),...(typeof args.keyId==="string"?{keyId:args.keyId}:{})}:{}), ...(cmd==="ssh_docker_query"?{query:args.query}:{}), ...(cmd==="ssh_pm2_status"?{git:!!args.git}:{}), ...(cmd==="ssh_terminal_open"?{container:args.container,cwd:args.cwd,database:args.database}:{}), ...(cmd === "ssh_monitor_start" ? {intervalSeconds: args.intervalSeconds} : {}), ...(cmd.startsWith("ssh_configuration_") ? {connectionId:args.connectionId, operationId:args.operationId, ...(args.snapshotId?{snapshotId:args.snapshotId}:{}), ...(args.reviewId?{reviewId:args.reviewId}:{}), ...(Array.isArray(args.selected)?{selected:args.selected}:{})} : {}), ...(cmd.startsWith("ssh_setup_") ? {connectionId:args.connectionId, ...(args.profileRevision?{profileRevision:args.profileRevision}:{}), ...(args.keyId?{keyId:args.keyId}:{}), ...(args.proofId?{proofId:args.proofId}:{}), ...(args.reviewId?{reviewId:args.reviewId}:{}), ...(args.alias?{alias:args.alias}:{}), ...(typeof args.username==="string"?{username:args.username}:{}), ...(typeof args.port==="number"?{port:args.port}:{})} : {}) });
          if(cmd==="ssh_project_env_read")return {path:args.path,content:(window as any).__envContent??"# keep\nAPI_URL=https://old.invalid\nTOKEN=fixture-env-secret\n",revision:String((window as any).__envRevision??1),size:80,permissions:33152};
          if(cmd==="ssh_project_env_review"){(window as any).__envDraft=args.content;return {token:"env-review",profileId:args.profileId,path:args.path,operation:"environment",bytes:args.content.length,backupPath:args.path+".backup",expiresInSeconds:120};}
          if(cmd==="ssh_file_commit"&&args.token==="env-review"){(window as any).__envContent=(window as any).__envDraft;(window as any).__envRevision=2;return {path:"/home/tester/.env",revision:"2",backupPath:"/home/tester/.backup"};}
          if(cmd==="ssh_file_reject"&&args.token==="env-review")return null;
          if(cmd==="ssh_proxy_workspace_review") {
            const w=window as any;w.__proxyReviews??={};const id=crypto.randomUUID();w.__proxyReviews[id]=args.request;
            return {id,command:"sudo -- fixed-proxy-worker",operation:args.request.operation,path:args.request.path??"",instanceId:args.request.instanceId??""};
          }
          if(cmd==="ssh_proxy_workspace_reject") {delete (window as any).__proxyReviews?.[args.reviewId];return null;}
          if(cmd==="ssh_proxy_workspace_execute") {
            const w=window as any;const r=w.__proxyReviews?.[args.reviewId];if(!r)throw "Review expired";delete w.__proxyReviews[args.reviewId];w.__proxyExecuted??=[];w.__proxyExecuted.push(r.operation);
            const instances=[{id:"system:caddy",identity:"a".repeat(64),manager:"caddy",kind:"system",name:"caddy.service",status:"active",config:"/etc/caddy/Caddyfile",roots:[{host:"/etc/caddy",container:"/etc/caddy",directory:true}],editable:true,actions:true},{id:"docker:"+"b".repeat(64),identity:"b".repeat(64),manager:"nginx",kind:"docker",name:"web-proxy",status:"running",config:"/etc/nginx/nginx.conf",roots:[{host:"/var/apps/nginx",container:"/etc/nginx",directory:true}],editable:true,actions:true,composeProject:"fixture",composeService:"proxy"},{id:"system:traefik",identity:"c".repeat(64),manager:"traefik",kind:"system",name:"traefik.service",status:"active",config:"/etc/traefik/traefik.yml",roots:[{host:"/etc/traefik",container:"/etc/traefik",directory:true}],editable:true,actions:true}];
            if(w.__proxyCustomLocation) Object.assign(instances[0], {config:"/var/www/caddy/Caddyfile",roots:[{host:"/var/www/caddy/Caddyfile",container:"/var/www/caddy/Caddyfile",directory:false}],editable:false,actions:false,message:"Nonstandard location; file viewing only."});
            const instance=instances.find(i=>i.id===r.instanceId)??instances[0];
            if(r.operation==="inventory"||r.operation==="inspect")return {instances:w.__noCaddy?[]:instances,warnings:[],locations:r.path?[{pid:321,ports:[80,443],manager:"caddy",config:r.path,evidence:"listener + executable + configuration argument",message:"Read-only discovery; no files changed.",instances:["system:caddy"]}]:[]};
            if(r.operation==="logs")return {logs:"fixture proxy logs"};
            if(r.operation==="save"&&w.__proxySaveFail)throw "Configuration changed outside VPS Pilot. Reopen configurations before saving.";
            if(r.operation==="save"&&instance.manager==="traefik"&&!args.acknowledgeTraefik)throw "Acknowledge validation limits";
            if(r.operation==="open"||r.operation==="save") {
              const path=instance.roots[0].host+"/"+instance.config.split("/").pop();
              w.__proxyContent??={};if(r.operation==="save")w.__proxyContent[r.path]=r.content;
              return {instance,files:[{path,content:w.__proxyContent[path]??(instance.manager==="caddy"?":8080 {\n respond \"fixture config secret\"\n}\n":instance.manager==="nginx"?"events {}\nhttp {}\n":"entryPoints: {}\n"),revision:r.operation==="save"?"d".repeat(64):"a".repeat(64),editable:true}],treeRevision:r.operation==="save"?"d".repeat(64):"a".repeat(64),...(r.operation==="save"?{message:"Proxy reloaded. Backup saved.",backupId:"123"}:{})};
            }
            return {message:r.operation==="restore"?"Previous file restored. Validate and reload to apply it.":"Proxy operation completed"};
          }
          if(cmd==="ssh_proxy_detect")return (window as any).__noCaddy?{manager:"caddy",installed:false,status:"Not installed",supported:false}:{manager:"caddy",installed:true,status:"active",supported:true,config:"/etc/caddy/Caddyfile"};
          if(cmd==="ssh_action_review"&&args.action.type==="proxyChange")return {id:"caddy-plan",profileId:args.profileId,serverName:"Fixture Alpha",address:"tester@alpha.invalid:22",command:"sudo -- python3 fixed-caddy-adapter "+args.action.operation,purpose:"Validate Caddy configuration and "+args.action.operation,privileged:true,expiresInSeconds:120,evidence:"Configuration snapshot"};
          if(cmd.startsWith("ssh_applications_")) {
            const w=window as any;
            w.__applicationState??={};w.__applicationReviews??={};
            const ids=["neovim","lazyvim-starter","git","curl","ripgrep","fd","fzf","jq","btop","unzip","tmux","bat","eza","rsync","direnv","bun","uv","go","herdr"];
            const inventory=(profileId:string)=>{
              const profile=profiles.find(p=>p.id===profileId)!;
              const installed=w.__applicationState[profileId]??=["git"];
              return {system:{name:profile.username==="root"?"AlmaLinux 9":"Debian 12",manager:profile.username==="root"?"dnf":"apt"},account:profile.username,home:profile.username==="root"?"/root":"/home/tester",items:ids.map(id=>({id,status:w.__applicationUnknown&&id==="neovim"?"unknown":installed.includes(id)?"installed":"missing",version:installed.includes(id)?"0.11.5":"",source:["neovim","lazyvim-starter","bun","uv","go","herdr"].includes(id)?"Application managed":"Signed distribution package",scope:["neovim","lazyvim-starter","bun","uv","go","herdr"].includes(id)?"user":"system",canRemove:installed.includes(id),message:""}))};
            };
            if(cmd==="ssh_applications_scan")return inventory(args.source.profileId);
            if(cmd==="ssh_applications_prepare"){
              if(w.__applicationReviewFailure)throw "Uninstall would remove dependent packages; operation refused";
              const id=crypto.randomUUID(),data=inventory(args.source.profileId);
              const value:any={reviewId:id,command:"/usr/bin/python3 fixed-application-worker",details:{item:args.item,operation:args.operation,system:data.system,account:data.account,home:data.home,packages:args.item==="fzf"?[{name:"fzf",version:"0.38",action:args.operation}]:[],tools:args.item==="neovim"?[{id:"neovim",version:"0.11.5",source:"https://github.com/neovim/neovim/releases",message:"Official stable release",artifacts:[{url:"https://github.com/neovim/neovim/releases",sha256:"a".repeat(64)}]}]:[],recovery:args.operation==="remove"?args.item+"-fixture":null}};
              if(w.__applicationNeedsCA&&args.item==="neovim"&&args.operation==="install"){value.details.bootstrap=true;value.details.tools=[];value.details.packages=[{name:"ca-certificates",version:"2026",action:"install"}];}
              w.__applicationReviews[id]={source:args.source,item:args.item,operation:args.operation,value};
              if(w.__holdApplicationReview)return new Promise(resolve=>{w.__releaseApplicationReview=()=>resolve(value);});
              return value;
            }
            if(cmd==="ssh_applications_reject"){delete w.__applicationReviews[args.reviewId];return;}
            if(cmd==="ssh_applications_apply"){
              const review=w.__applicationReviews[args.reviewId];delete w.__applicationReviews[args.reviewId];if(!review)throw "Review expired";
              w.__applicationApplyCount=(w.__applicationApplyCount??0)+1;
              args.onProgress.onmessage({phase:"running",message:"Applying reviewed application action"});
              if(w.__applicationApplyFailure)throw "Application verification failed; check installed before retrying";
              const installed=w.__applicationState[review.source.profileId];
              if(review.value.details.bootstrap){w.__applicationNeedsCA=false;return {...inventory(review.source.profileId),nextItem:"neovim",message:"Prerequisites installed"};}
              if(review.operation==="install")installed.push(review.item);
              if(review.operation==="remove")w.__applicationState[review.source.profileId]=installed.filter((id:string)=>id!==review.item);
              return {...inventory(review.source.profileId),message:"Verified application action"};
            }
          }
          if(cmd==="ssh_pm2_workflows_load")return localStorage.getItem("__pm2Workflows")??'{"version":1,"apps":[]}';
          if(cmd==="ssh_pm2_workflows_save"){
            if((window as any).__pm2SaveFailure)throw new Error("Workflow save failed");
            localStorage.setItem("__pm2Workflows",args.value);return null;
          }
          if(cmd==="ssh_pm2_status"&&args.git)return {processes:[{id:0,repository:0},{id:1,repository:1}],repositories:[{state:"ready",branch:"main",branches:5,ahead:1,behind:3,upstream:true,remoteFresh:true,changed:2,staged:0,modified:1,untracked:1,conflicts:0,files:[{name:"bun.lock",status:" M"},{name:"install.log",status:"??"}],partial:false,checkedAt:Date.now()},{state:"notRepository"}]};
          if(cmd==="ssh_pm2_status"&&(window as any).__pm2Missing)return {installed:false,processes:[]};
          if(cmd==="ssh_pm2_status"&&args.process!==undefined&&(window as any).__holdPm2Logs)return new Promise(resolve=>{(window as any).__releasePm2Logs=()=>resolve({logs:"late fixture log"});});
          if(cmd==="ssh_pm2_status")return args.process!==undefined?{logs:"fixture log entry"}:{installed:true,processes:[{id:0,name:"web",folder:"/home/tester",status:"online",cpu:1,memory:1048576,restarts:2,uptime:Date.now()-60000},...((window as any).__pm2Extra?[{id:1,name:"api",folder:"/home/tester/api",status:"online",cpu:1,memory:1048576,restarts:0,uptime:Date.now()-1000}]:[])]};
          if(cmd==="ssh_pm2_review"){
            const id=crypto.randomUUID();const w=window as any;w.__pm2Reviews??={};w.__pm2Reviews[id]=args.deployment;return id;
          }
          if(cmd==="ssh_pm2_apply"){
            const w=window as any;w.__pm2Applied??=[];w.__pm2Applied.push(w.__pm2Reviews[args.reviewId]);
            args.output.onmessage({step:0,status:"running"});
            if(w.__pm2Hold) { args.output.onmessage({step:0,status:"output",text:"fixture streaming output\n"}); await new Promise<void>(resolve=>{w.__pm2Release=resolve;}); }
            if(w.__pm2Fail&&w.__pm2Applied.length===1) {
              if(w.__pm2Detailed) {args.output.onmessage({step:0,status:"succeeded",code:0});args.output.onmessage({step:1,status:"running"});args.output.onmessage({step:1,status:"output",text:"fixture build diagnostic\n"});args.output.onmessage({step:1,status:"failed",code:1});}
              throw "Fixture build failed";
            }
            args.output.onmessage({status:"succeeded"});return null;
          }
          if (cmd === "app_security_status") return { enabled: false, locked: false, available: false };
          if (cmd === "app_bootstrap") {
            if ((window as any).__databaseUnavailable) throw new Error("Fixture database unavailable");
            return {
              settings: JSON.parse(localStorage.getItem("__fixture_settings") ?? JSON.stringify({liveStats:true,intervalSeconds:1,visibleStats:["cpu","ram","storage","diskIo","network"],zoomPercent:100})),
              documents: JSON.parse(localStorage.getItem("__fixture_documents") ?? "{}"),
            };
          }
          if (cmd === "app_save_settings") {
            if ((window as any).__databaseSaveFailure) throw new Error("Fixture save failure");
            localStorage.setItem("__fixture_settings", JSON.stringify(args.settings));
            return args.settings;
          }
          if (cmd === "app_save_document") {
            if ((window as any).__holdDocumentSave)
              await new Promise<void>(resolve=>{documentSaveReleases.push(resolve);});
            if ((window as any).__documentSaveFailures > 0) {
              (window as any).__documentSaveFailures -= 1;
              throw new Error("Fixture document save failure");
            }
            if ((window as any).__documentSaveFailure) throw new Error("Fixture document save failure");
            const docs = JSON.parse(localStorage.getItem("__fixture_documents") ?? "{}");
            if (!args.import || docs[args.key] === undefined) docs[args.key] = args.value;
            localStorage.setItem("__fixture_documents", JSON.stringify(docs));
            return docs[args.key];
          }
          if (cmd === "app_apply_zoom") {
            (window as any).__appliedZoom = args.zoomPercent;
            return;
          }
          if (cmd === "plugin:app|version") return "0.2.2";
          if (cmd === "plugin:updater|check") {
            if (!(window as any).__updateVersion) return null;
            return {
              rid: 12,
              currentVersion: "0.2.2",
              version: (window as any).__updateVersion,
              body: "Sidebar and version improvements",
              rawJson: {},
            };
          }
          if (cmd === "plugin:updater|download_and_install") {
            args.onEvent.onmessage({ event: "Started", data: { contentLength: 100 } });
            args.onEvent.onmessage({ event: "Progress", data: { chunkLength: 50 } });
            await new Promise((resolve) => setTimeout(resolve, 20));
            return;
          }
          if (cmd === "plugin:process|restart") throw "Restart unavailable in fixture";
          if (cmd === "app_setup_keys_list") {
            if ((window as any).__keyListFailure) throw "Fixture local key vault is unavailable";
            const fixture=()=>({keys:storedSetupKeys(),issues:(window as any).__keyIssues??[],storagePath:"/fixture/.ssh",legacyStoragePath:"/fixture/setup-keys",truncated:false});
            if ((window as any).__holdKeyList) return new Promise(resolve=>{(window as any).__releaseKeyList=()=>resolve(fixture());});
            return fixture();
          }
          if (cmd === "app_setup_key_check_name") {
            const name=typeof args.fileName==="string"?args.fileName:"";
            if((window as any).__keyNameCheckFailure)throw "Fixture key name check failed.";
            const result=()=>keyNameResult(name);
            if((window as any).__holdKeyNameCheck)return new Promise(resolve=>{keyNameChecksHeld.set(name,{resolve,result});});
            return result();
          }
          if (cmd === "app_setup_key_generate") {
            if ((window as any).__keyGenerateFailure) throw "Fixture local key generation failed";
            const passphrase=typeof args.passphrase==="string"?args.passphrase:"";
            const bytes=new TextEncoder().encode(passphrase).length;
            if(bytes!==0&&(bytes<12||bytes>4096))throw "Use an empty passphrase for an unencrypted key, or 12 to 4096 bytes for an encrypted key.";
            const fileName=typeof args.fileName==="string"?args.fileName:null;
            const build=()=>{
              const keyId=crypto.randomUUID();
              const name=fileName??`vps-pilot_${keyId}`;
              if(fileName!==null){
                const occupied=occupiedKeyNames();
                if(occupied.has(fileName)||occupied.has(`${fileName}.pub`))throw "A file or folder already uses this key name. The private key was not published; nothing was overwritten.";
              }
              const key={keyId,fingerprint:`SHA256:fixture${keyId.slice(0,8)}`,algorithm:"ssh-ed25519",encrypted:bytes>0,path:`/fixture/.ssh/${name}`,location:"ssh"};
              if(fileName!==null)saveFixtureKeyFiles([...fixtureKeyFiles(),fileName,`${fileName}.pub`]);
              const keys=storedSetupKeys();keys.push(key);saveSetupKeys(keys);
              return key;
            };
            if((window as any).__holdKeyGenerate)return new Promise(resolve=>{(window as any).__releaseKeyGenerate=()=>resolve(build());});
            return build();
          }
          if (cmd === "app_setup_key_select") {
            if ((window as any).__keySelectFailure) throw "Fixture key selection failed.";
            const build=()=>{
              if ((window as any).__keySelectCancel) return {status:"canceled",key:null};
              const fixture=(window as any).__keySelectFixture??{fingerprint:"SHA256:fixtureExternalKey",algorithm:"ssh-ed25519",encrypted:false,path:"/fixture/keys/external key",location:"external"};
              const keyId=fixture.keyId??crypto.randomUUID();
              const key={keyId,fingerprint:fixture.fingerprint,algorithm:fixture.algorithm,encrypted:Boolean(fixture.encrypted),path:fixture.path,location:fixture.location??"external"};
              const keys=storedSetupKeys();
              if(!keys.some((item:any)=>item.keyId===keyId)){keys.push(key);saveSetupKeys(keys);}
              return {status:"selected",key};
            };
            if((window as any).__holdKeySelect){
              return new Promise((resolve,reject)=>{const id=String(++keySelectSequence);keySelectHeld.set(id,{resolve,reject,build});});
            }
            return build();
          }
          if (cmd === "app_setup_key_use_ssh_directory") {
            if((window as any).__keyCopyFailure)throw "A different encrypted copy already exists. Nothing was overwritten.";
            const keys=storedSetupKeys();
            const key=keys.find((item:any)=>item.keyId===args.keyId);
            if(!key)throw "Selected local key is unavailable.";
            const already=key.location==="ssh";
            key.location="ssh";
            key.path=`/fixture/.ssh/vps-pilot_${key.keyId}`;
            saveSetupKeys(keys);
            return {status:already?"already":"copied",key};
          }
          if (cmd === "app_setup_key_export") {
            const key=storedSetupKeys().find((item:any)=>item.keyId===args.keyId);
            if(!key)throw "Selected local key is unavailable.";
            const encrypted=Boolean(key.encrypted);
            if ((window as any).__keyExportFailure) throw "Fixture key backup failed";
            if ((window as any).__keyExportCancel) return {status:"canceled",path:null,encrypted};
            const result={status:"exported",path:`/fixture/backups/${key.keyId}.key`,encrypted};
            if((window as any).__holdKeyExport)return new Promise(resolve=>{(window as any).__releaseKeyExport=()=>resolve(result);});
            return result;
          }
          if(cmd==="ssh_setup_key_verify"){
            setupAccessMeta.verifyPassphraseState=args.passphrase===null||args.passphrase===undefined?"none":"provided";
            if((window as any).__setupVerifyFailure)throw "The server rejected the selected key.";
            if((window as any).__holdSetupVerify)return new Promise((resolve,reject)=>{
              setupAccessHeld.verify.set(args.keyId,{resolve:(proof:any)=>{setupProofs.set(proof.proofId,proof);setupAccessMeta.proofs++;resolve(proof);},reject,build:()=>buildSetupProof(args)});
            });
            const proof=buildSetupProof(args);
            setupProofs.set(proof.proofId,proof);
            setupAccessMeta.proofs++;
            return proof;
          }
          if(cmd==="ssh_setup_config_review"){
            if((window as any).__setupReviewFailure)throw "Fixture SSH config review unavailable.";
            if((window as any).__holdSetupReview)return new Promise((resolve,reject)=>{
              setupAccessHeld.review.set(args.proofId,{resolve:(review:any)=>{setupReviews.set(review.reviewId,review);setupAccessMeta.reviews++;resolve(review);},reject,build:()=>buildSetupReview(args)});
            });
            const review=buildSetupReview(args);
            setupReviews.set(review.reviewId,review);
            setupAccessMeta.reviews++;
            return review;
          }
          if(cmd==="ssh_setup_config_save"){
            pruneSetupAccess();
            const review=setupReviews.get(args.reviewId);
            setupReviews.delete(args.reviewId);
            if(!review)throw "The SSH config review expired or is unavailable. Create a new review.";
            if(review.expiresAtMs<=Date.now())throw "The SSH config review expired. Nothing was written.";
            if((window as any).__setupSaveFailure)throw "The SSH config save could not complete. Nothing was written.";
            setupAccessMeta.saves++;
            setupAccessMeta.savedAliases.push(review.alias);
            setupAccessMeta.savedReviewIds.push(review.reviewId);
            savedConfigHosts.push({alias:review.alias,host:review.host,port:review.port,username:review.username,identityFile:null,passwordAllowed:false,blockedReason:null});
            return {status:"saved",alias:review.alias,destination:review.destination,backupPath:"/fixture/.ssh/.vps-pilot-config-backup-fixture"};
          }
          if(cmd==="ssh_setup_config_reject"){
            setupReviews.delete(args.reviewId);
            setupAccessMeta.rejects++;
            setupAccessMeta.rejectedReviewIds.push(args.reviewId);
            return null;
          }
          if(cmd==="ssh_setup_admin_review"){
            if(args.username==="root")throw "Choose an administrator other than root.";
            if(profiles.find(profile=>profile.id===args.profileId)?.username!=="tester"&&profiles.find(profile=>profile.id===args.profileId)?.username!=="root")throw "Administrator setup uses the existing root connection. Connect this profile as root first.";
            if(args.mode!=="new"&&args.mode!=="existing")throw "Choose whether to create a new administrator or use an existing account.";
            const action=args.mode==="new"?"create":"adopt";
            const review={reviewId:crypto.randomUUID(),profileId:args.profileId,profileRevision:profiles.find(profile=>profile.id===args.profileId)!.revision,connectionId:args.connectionId,keyId:args.keyId,keyFingerprint:storedSetupKeys().find((item:any)=>item.keyId===args.keyId)?.fingerprint??"SHA256:fixture",sourceUsername:profiles.find(profile=>profile.id===args.profileId)!.username,username:args.username,host:profiles.find(profile=>profile.id===args.profileId)!.host,port:profiles.find(profile=>profile.id===args.profileId)!.port,osId:"debian",osVersion:"12",action,plannedHome:`/home/${args.username}`,home:action==="adopt"?`/home/${args.username}`:null,command:"python3 [fixed staged administrator helper]",purpose:"Create or adopt the planned non-root administrator.",expiresAtMs:Date.now()+180000};
            adminReviews.set(review.reviewId,review);
            (window as any).__adminSource={id:args.profileId,username:review.sourceUsername,target:review.username};
            ((window as any).__adminMeta??={reviews:0,applies:0,verifies:0,promotions:0,reviewedModes:[] as string[],usernames:[] as string[]}).reviews++;
            ((window as any).__adminMeta).reviewedModes.push(args.mode);
            return review;
          }
          if(cmd==="ssh_setup_admin_apply"){
            const review=adminReviews.get(args.reviewId);
            adminReviews.delete(args.reviewId);
            if(!review)throw "This administrator review expired or was already used. Create a new review.";
            if((window as any).__adminApplyFailure)throw "Fixture administrator apply failed.";
            (window as any).__adminMeta.applies++;
            if(review.action==="create"&&(!args.password||String(args.password).length===0))throw "Enter the sudo password for the new administrator account.";
            return {status:review.action==="create"?"created":"adopted",username:review.username,sourceUsername:review.sourceUsername,osId:"debian",osVersion:"12"};
          }
          if(cmd==="ssh_setup_admin_reject"){adminReviews.delete(args.reviewId);return null;}
          if(cmd==="ssh_setup_admin_verify"){
            if((window as any).__adminVerifyFailure)throw "Selected key authentication failed; administrator access was not verified.";
            adminProofs.set(args.keyId,args.username);
            (window as any).__adminMeta.verifies++;

            return {proofId:crypto.randomUUID(),profileId:args.profileId,profileRevision:profiles.find(profile=>profile.id===args.profileId)!.revision,connectionId:args.connectionId,keyId:args.keyId,keyFingerprint:storedSetupKeys().find((item:any)=>item.keyId===args.keyId)?.fingerprint??"SHA256:fixture",host:profiles.find(profile=>profile.id===args.profileId)!.host,sourceUsername:profiles.find(profile=>profile.id===args.profileId)!.username,username:args.username,port:profiles.find(profile=>profile.id===args.profileId)!.port,sudoVerified:true,expiresAtMs:Date.now()+((window as any).__adminProofExpiryMs??120000)};
          }
          if(cmd==="ssh_setup_admin_promote"){
            if((window as any).__adminPromoteFailure)throw "The profile could not be saved. The administrator is verified and its live connection was kept.";
            if(!(window as any).__adminMeta?.verifies)throw "The administrator proof expired or was already used.";
            const admin=(window as any).__adminMeta;
            if(admin.promoted)throw "The administrator proof expired or was already used.";
            admin.promotions++;
            admin.promoted=true;
            const saved={id:"33333333-3333-4333-8333-333333333333",revision:"c",name:"Fixture Alpha (administrator)",host:"alpha.invalid",username:admin.username??"deploy",port:22,identityFile:"/fixture/.ssh/fixture-key",passwordAllowed:false};
            if(!profiles.some(profile=>profile.id===saved.id))profiles.push(saved);
            return {profile:saved,previousUsername:(window as any).__adminSource.username,sourceProfileId:(window as any).__adminSource.id,connectionId:"connection-admin-promoted",connected:true};
          }
          if(cmd==="ssh_setup_key_install_review"){
            if((window as any).__installReviewFailure)throw "Fixture installation review unavailable.";
            const build=()=>{
              const review=buildInstallReview(args);
              installReviews.set(review.reviewId,review);
              setupInstallMeta.reviews++;
              return review;
            };
            if((window as any).__holdInstallReview)return new Promise((resolve,reject)=>{
              installReviewHeld.set(crypto.randomUUID(),{resolve,reject,build});
            });
            return build();
          }
          if(cmd==="ssh_setup_key_install_apply"){
            pruneInstallReviews();
            const review=installReviews.get(args.reviewId);
            installReviews.delete(args.reviewId);
            if(!review)throw "The installation review expired or is unavailable. Create a new review.";
            if(review.expiresAtMs<=Date.now())throw "The installation review expired. Nothing was appended.";
            const finish=()=>{
              setupInstallMeta.applies++;
              setupInstallMeta.appliedReviewIds.push(review.reviewId);
              if((window as any).__installApplyFailure)throw "Fixture key installation failed.";
              if(review.alreadyPresent)return {status:"alreadyPresent",backupPath:null,username:review.username,port:review.port};
              return {status:"installed",backupPath:review.backupPlanned?"/home/tester/.ssh/authorized_keys.vps-pilot-backup-fixture":null,username:review.username,port:review.port};
            };
            if((window as any).__holdInstallApply)return new Promise((resolve,reject)=>{installApplyHeld={resolve,reject,finish};});
            return finish();
          }
          if(cmd==="ssh_setup_key_install_reject"){
            installReviews.delete(args.reviewId);
            setupInstallMeta.rejects++;
            setupInstallMeta.rejectedReviewIds.push(args.reviewId);
            return null;
          }
          if(cmd==="ssh_files_list"){
            const path=args.path;
            const meta=(path:string,kind:string,size=14)=>({name:path.split("/").pop(),path,kind,size,permissions:kind==="directory"?16877:33184,modified:1700000000,uid:1000,gid:1000});
            const children=(key:string)=>key.startsWith(args.profileId+":"+path+(path==="/"?"":"/"))&&key.slice(args.profileId.length+1).split("/").slice(0,-1).join("/")===path;
            const entries=path==="/"?[meta("/home","directory"),meta("/etc","directory")]:path==="/home"?[meta("/home/tester","directory")]:[
              ...[...directories].filter(children).map(key=>meta(key.slice(args.profileId.length+1),"directory")),
              ...[...remoteFiles.keys()].filter(children).map(key=>meta(key.slice(args.profileId.length+1),"file")),
              ...(path==="/home/tester"?[meta("/home/tester/link.yaml","symlink")]:[])
            ];
            return {path,parent:path==="/"?null:path.split("/").slice(0,-1).join("/")||"/",truncated:false,entries};
          }
          if(cmd==="ssh_files_size")return {path:args.path,bytes:1024,entries:3,complete:true,observedAt:1700000000};
          if(cmd==="ssh_files_review_operation"){
            const input=args.input,token=crypto.randomUUID();
            const items=input.kind==="mkdir"?[{source:"",destination:input.destination+"/"+input.name,kind:"directory"}]:input.paths.map((path:string)=>({source:path,destination:["copy","move"].includes(input.kind)?input.destination+"/"+(input.name??path.split("/").pop())+(input.kind==="copy"?" copy":""):input.kind==="trash"?"/home/tester/.vps-pilot-trash-fixture/original":null,kind:"file"}));
            const review={token,profileId:args.profileId,serverName:"Fixture Alpha",operation:input.kind,items,entries:items.length,bytes:14,expiresInSeconds:120,excludedEntries:0,localDestination:input.kind==="download"?"/fixture/download.zip":null};
            operationReviews.set(token,review);return review;
          }
          if(cmd==="ssh_files_reject_operation"){operationReviews.delete(args.token);return;}
          if(cmd==="ssh_files_execute_operation"){
            const plan=operationReviews.get(args.token);operationReviews.delete(args.token);
            if(!plan)throw "Review expired.";
            if((window as any).__holdFileOperation){
              args.output.onmessage({completed:0,total:plan.items.length,bytes:0,current:plan.items[0].source});
              return new Promise(resolve=>{pendingOperation=resolve;});
            }
            const completed=plan.items.map((item:any)=>{
              const key=args.profileId+":"+item.source,data=remoteFiles.get(key);
              if(plan.operation==="copy"&&data)remoteFiles.set(args.profileId+":"+item.destination,{...data});
              if(plan.operation==="move"&&data){remoteFiles.delete(key);remoteFiles.set(args.profileId+":"+item.destination,{...data});}
              if(plan.operation==="mkdir")directories.add(args.profileId+":"+item.destination);
              if(plan.operation==="trash")remoteFiles.delete(key);
              return {...item,restoreId:plan.operation==="trash"?crypto.randomUUID():null};
            });return {status:"completed",completed,retained:[],error:null};
          }
          if(cmd==="ssh_files_cancel"){if(pendingOperation){pendingOperation({status:"cancelled",completed:[],retained:[],error:"File operation cancelled."});pendingOperation=null;return true;}return false;}
          if(cmd==="ssh_file_read") {
            const file=remoteFiles.get(`${args.profileId}:${args.path}`);
            if(!file)throw "Remote file does not exist.";
            return {path:args.path,...file,size:file.content.length,permissions:33184};
          }
          if(cmd==="ssh_file_review" || cmd==="ssh_file_upload") {
            if((window as any).__remoteFileChanged)throw "The file changed since it was opened. Reload it and review your changes again.";
            if(cmd==="ssh_file_upload" && (window as any).__uploadCancelled)return null;
            const path=cmd==="ssh_file_upload"?"/home/tester/upload.txt":args.path;
            const current=remoteFiles.get(`${args.profileId}:${path}`);
            const token=crypto.randomUUID();
            const result={token,profileId:args.profileId,serverName:profiles.find(profile=>profile.id===args.profileId)?.name,path,backupPath:current?"/home/tester/.vps-pilot-backup-fixture":null,operation:cmd==="ssh_file_upload"?"upload":"edit",bytes:cmd==="ssh_file_upload"?15:new TextEncoder().encode(args.content).length,expiresInSeconds:120};
            fileReviews.set(token,{...result,content:cmd==="ssh_file_upload"?"uploaded fixture":args.content,revision:current?.revision});
            return result;
          }
          if(cmd==="ssh_file_commit") {
            const review=fileReviews.get(args.token);
            fileReviews.delete(args.token);
            if(!review || review.profileId!==args.profileId)throw "File review unavailable.";
            if((window as any).__fileSaveFailure)throw "The destination changed after review. No replacement was made.";
            const revision=String(Number(review.revision??"0")+1);
            remoteFiles.set(`${args.profileId}:${review.path}`,{content:review.content,revision});
            return {path:review.path,backupPath:review.backupPath,revision};
          }
          if(cmd==="ssh_file_reject"){fileReviews.delete(args.token);return;}
          if(cmd==="ssh_file_download")return true;
          if (cmd === "plugin:dialog|open") return "/home/tester/.ssh/vps_fixture";
          if (cmd === "ssh_profiles") return profiles;
          if (cmd === "ssh_forward_list") return Array.from(forwards.values());
          if (cmd === "ssh_forward_start") {
            const existing = Array.from(forwards.values()).find((forward) => forward.profileId === args.profileId && forward.fromHost === args.fromHost && forward.sourceProfileId === args.sourceProfileId && forward.fromPort === args.fromPort && forward.toPort === args.toPort);
            const forward = { id: existing?.id ?? crypto.randomUUID(), profileId: args.profileId, fromHost: args.fromHost, sourceProfileId: args.sourceProfileId, fromPort: args.fromPort, toPort: args.toPort, active: true };
            forwards.set(forward.id, forward);
            saveForwards();
            return forward;
          }
          if (cmd === "ssh_forward_stop" || cmd === "ssh_forward_resume") {
            const forward = forwards.get(args.id);
            if (forward) forwards.set(args.id, { ...forward, active: cmd === "ssh_forward_resume" });
            saveForwards();
            return;
          }
          if (cmd === "ssh_forward_delete") { forwards.delete(args.id); saveForwards(); return; }
          if (cmd === "ssh_save_profile") {
            const input=args.input;
            const existing=profiles.find(profile=>profile.id===input.id);
            if(!existing){
              const created={id:"33333333-3333-4333-8333-333333333333",revision:"c",name:input.name,host:input.host,username:input.username,port:input.port,identityFile:input.identityFile??null,passwordAllowed:input.passwordAllowed!==false};
              profiles.push(created);
              return {...created};
            }
            existing.name=input.name;
            existing.host=input.host;
            existing.username=input.username;
            existing.port=input.port;
            existing.identityFile=input.identityFile??null;
            existing.passwordAllowed=input.passwordAllowed!==false;
            return {...existing};
          }
          if (cmd === "ssh_incoming_connections") return {port:args.profileId===first?22:2222,connections:Array.from({length:args.profileId===first?3:1},(_,i)=>({peer:`192.0.2.${i+1}`,port:50000+i,local:"203.0.113.1"}))};
          if (cmd === "ssh_inspect") {
            if ((window as any).__inspectError) throw "Fixture connection test failed";
            return {profileId:args.profileId,challengeId:"fixture-challenge",status:"known",observed:{algorithm:"ssh-ed25519",fingerprint:"SHA256:fixture"},previous:null};
          }
          if (cmd === "ssh_statuses") return profiles.map((profile) => ({ profileId: profile.id, connectionId: (window as any).__configurationDisconnected && profile.id===first ? null : `connection-${profile.id}-${(window as any).__connectionGeneration??1}`, status: profile.id===first && (window as any).__connectionPresentation ? (window as any).__connectionPresentation : (window as any).__configurationDisconnected && profile.id===first ? "disconnected" : "connected", error: profile.id===first && (window as any).__connectionPresentation === "failed" ? "Fixture connection failed" : null }));
          if(cmd === "ssh_configuration_describe") {
            if((window as any).__holdConfigurationDescribe) await new Promise(resolve=>{(window as any).__releaseConfigurationDescribe=resolve;});
            return "python3 [fixed read-only configuration probe]";
          }
          if(cmd === "ssh_configuration_snapshot") {
            if((window as any).__configurationFailure) throw "Fixture configuration unavailable";
            const key = configurationKey(args);
            if((window as any).__holdConfiguration) {
              if(typeof args.operationId !== "string" || !args.operationId) throw "Fixture configuration snapshot requires a client operationId.";
              if(heldConfiguration.has(key)) throw "Fixture configuration snapshot is already pending for this operation.";
              return new Promise((resolve,reject)=>{heldConfiguration.set(key,{resolve,reject});});
            }
            const snapshot = configurationEvidence(args.profileId,args.connectionId);
            configurationStoreSnapshot(snapshot);
            return snapshot;
          }
          if(cmd === "ssh_configuration_review") {
            if((window as any).__configurationReviewFailure) throw "Fixture configuration review unavailable";
            const now = Date.now();
            configurationPrune(now);
            const snapshot = configurationSnapshots.get(args.profileId);
            if(!snapshot || snapshot.snapshotId !== args.snapshotId || snapshot.connectionId !== args.connectionId) throw "Inspection evidence changed. Inspect this server again.";
            if(!Array.isArray(args.selected) || !args.selected.length || args.selected.length > 6 || new Set(args.selected).size !== args.selected.length) throw "Configuration review selection is invalid.";
            const record = {id:crypto.randomUUID(),profileId:args.profileId,connectionId:args.connectionId,profileRevision:configurationProfileRevision(args.profileId),snapshotId:snapshot.snapshotId,observedAt:snapshot.observedAt,expiresAt:now+120000,canExecute:false,items:configurationReviewItems(snapshot,args.selected),created:now};
            configurationReviews.set(record.id,record);
            while(configurationReviews.size > 100) configurationReviews.delete(configurationReviews.keys().next().value as string);
            if((window as any).__holdConfigurationReview) {
              return new Promise((resolve,reject)=>{heldConfigurationReviews.set(args.profileId,{resolve,reject,record});});
            }
            return configurationReviewResponse(record);
          }
          if(cmd === "ssh_configuration_review_validate") {
            if((window as any).__configurationReviewValidationFailure) throw "Fixture configuration review validation unavailable";
            const now = Date.now();
            configurationPrune(now);
            const record = configurationReviews.get(args.reviewId);
            if(!record) throw "Configuration review expired. Create a new review.";
            if(record.profileId !== args.profileId || record.connectionId !== args.connectionId) throw "Configuration review no longer matches this server.";
            const snapshot = configurationSnapshots.get(args.profileId);
            if(!snapshot || snapshot.snapshotId !== record.snapshotId || snapshot.connectionId !== record.connectionId || snapshot.profileRevision !== record.profileRevision) throw "Inspection evidence changed. Inspect this server again.";
            return configurationReviewResponse(record);
          }
          if(cmd === "ssh_configuration_cancel") {
            if((window as any).__configurationCancelFailure) throw "Fixture cancellation unavailable";
            const key = configurationKey(args);
            if(!heldConfiguration.has(key)) return;
            if((window as any).__holdConfigurationCancel) {
              if(heldConfigurationCancels.has(key)) throw "Fixture configuration cancellation is already pending.";
              return new Promise(resolve=>{heldConfigurationCancels.set(key,{resolve});});
            }
            if((window as any).__configurationLateSuccess) return;
            const held=heldConfiguration.get(key)!;
            heldConfiguration.delete(key);
            held.reject("Inspection canceled.");
          }
          if (cmd === "ssh_config_hosts") return savedConfigHosts;
          if(cmd==="ssh_docker_snapshot" && (window as any).__failDockerResources)throw "Resource inventory unavailable.";
          if(cmd==="ssh_docker_snapshot")return {snapshot:managementSnapshot(),enabled:true};
          if(cmd==="ssh_docker_review"){
            const request=JSON.parse(args.request),token=crypto.randomUUID();
            (window as any).__lastDockerUpdate=request.updateExisting;
            const evidence={action:request.action,target:request.target,name:request.action==="cleanup"?"dangling-fixture":request.target==="a".repeat(64)?"web":request.target,command:"docker "+request.action+" -- "+request.target,warning:"No automatic rollback or retry.",engine:{id:"fixture-engine-id",version:"29.0"},blocked:[] as string[],services:[] as any[]};
            if(request.action==="cleanupBatch"){
              Object.assign(evidence,{confirmation:"DELETE "+request.targets.length,items:request.targets.map((t:any)=>{const r=managementSnapshot().cleanup.find(r=>r.id===t.id&&r.kind===t.kind);return {kind:t.kind,target:t.id,name:r?.name??t.id};})});
            }
            if(request.action==="systemPrune"){
              Object.assign(evidence,{name:"Docker system prune",confirmation:"PRUNE",items:[],cache:{records:2,active:0,size:"2MB",reclaimable:"1MB"},allImages:request.allImages,
                command:"docker system prune --filter until=123"+(request.allImages?" --all":""),warning:"No Docker dry run exists. This is a preflight estimate, not an exact deletion list. Volumes are never included.",
                blocked:(window as any).__blockedPrune?["Protected workload blocks global prune"]:[]});
            }
            if(request.action==="deploy"){
              const content=request.content;
              evidence.services=[{name:"app",image:"alpine:3.24",ports:["8080"],environment:content.includes("PASSWORD")?["PASSWORD"]:[]}];
              if(content.includes("privileged"))evidence.blocked=["Host privileges are protected"];
            }
            managementPlans.set(token,{request,evidence});return {token,serverName:"Fixture Alpha",evidence,enabled:true};
          }
          if(cmd==="ssh_docker_cancel"){
            (window as any).__resolveCleanup?.();return;
          }
          if(cmd==="ssh_docker_reject"){managementPlans.delete(args.token);return;}
          if(cmd==="ssh_docker_execute"){
            const plan=managementPlans.get(args.token);managementPlans.delete(args.token);
            if(!plan)throw "Review expired or already used.";
            if((window as any).__dockerStale)throw "Docker state changed after review; nothing was changed.";
            if(plan.request.action==="cleanupBatch"){
              args.progress.onmessage({stage:"cleanupReady",message:"Removing selected resources"});
              if((window as any).__holdCleanup)return new Promise(resolve=>{
                (window as any).__resolveCleanup=()=>{cleanupRemoved=true;resolve({status:"cancelled",message:"Removed 1 of 2 selected resources. Remaining items were canceled.",items:plan.evidence.items.map((item:any,index:number)=>({kind:item.kind,id:item.target,name:item.name,status:index?"skipped":"removed",message:index?"Not started: canceled.":"Removed."})),snapshot:managementSnapshot()});};
              });
              cleanupRemoved=true;
              return {status:"completed",message:"Removed selected resources.",items:plan.evidence.items.map((item:any)=>({kind:item.kind,id:item.target,name:item.name,status:"removed",message:"Removed."})),reclaimedBytes:null,snapshot:managementSnapshot()};
            }
            if(plan.request.action==="systemPrune")return {status:"completed",message:"Docker system prune completed.",reclaimedBytes:1048576,snapshot:managementSnapshot()};
            if(plan.request.action==="cleanup")cleanupRemoved=true;
            if(plan.request.action==="stop")webState="exited";
            if(plan.request.action==="start"||plan.request.action==="restart")webState="running";
            args.progress.onmessage({stage:"finished",message:"Operation finished"});
            return {status:"completed",message:"Docker confirmed the operation",backup:plan.request.action==="deploy"?"/srv/my-app/.vps-pilot-compose-backup-fixture/compose.yaml":null,snapshot:managementSnapshot()};
          }
          if(cmd==="ssh_setup_packages_command") return "python3 -I -S -u -c 'fixed setup fixture'";
          if(cmd==="ssh_setup_packages_scan") return {items:args.source.items.map((id:string)=>({id,status:((window as any).__setupInstalled??["git"]).includes(id)?"installed":"missing",message:""}))};
          if(cmd==="ssh_setup_packages_prepare") {const id=crypto.randomUUID();(window as any).__setupPackageApproval={id,source:args.source};return {reviewId:id,command:"python3 fixed setup fixture",purpose:"Apply selected setup changes",verificationCommands:args.source.kind==="security-apply"?Array(3).fill("sudo -S -k -- id -u"):[],items:args.source.items.map((id:string)=>({id,version:"1.2.3",source:"Official fixture source",message:""}))};}
          if(cmd==="ssh_setup_packages_apply") {
            const approval=(window as any).__setupPackageApproval;if(!approval||approval.id!==args.reviewId)throw "Apply request expired";
            delete (window as any).__setupPackageApproval;
            if(approval.source.kind==="security-apply"){
              (window as any).__securityApplies=((window as any).__securityApplies??0)+1;
              for(const phase of ["current","staged","final"]){args.onProgress.onmessage({phase,port:phase==="current"?22:52022,command:"sudo -S -k -- id -u"});args.onProgress.onmessage({phase:phase+"-verified"});}
              return {candidateId:"fixture-verified-endpoint",items:[{id:"ufw",status:"installed",message:"SSH settings verified",rules:"Status: active\n[ 1] 52022/tcp ALLOW IN Anywhere",ssh:{ports:[52022],passwordauthentication:"no",permitrootlogin:"no"}}]};
            }
            if(approval.source.kind?.startsWith("firewall"))return {items:[{id:"ufw",status:"installed",message:"",rules:"Status: active\n[ 1] 22/tcp ALLOW IN Anywhere",ssh:{port:"22",passwordauthentication:"yes",permitrootlogin:"without-password"}}]};
            (window as any).__setupInstallSelections??=[];(window as any).__setupInstallSelections.push(approval.source.items);
            const finish=()=>{const items=approval.source.items.map((id:string)=>({id,status:(window as any).__setupPackageFail&&id==="jq"?"failed":"installed",message:(window as any).__setupPackageFail&&id==="jq"?"Package lock unavailable":""}));(window as any).__setupInstalled=[...new Set([...(window as any).__setupInstalled??["git"],...items.filter((item:any)=>item.status==="installed").map((item:any)=>item.id)])];return {items};};
            if((window as any).__setupPackageHold){ args.onProgress.onmessage({id:approval.source.items[0],status:"installing",message:""});return await new Promise(resolve=>{(window as any).__releaseSetupInstall=()=>resolve(finish());}); }
            return finish();
          }
          if(cmd==="ssh_setup_security_save"){
            if((window as any).__securitySaveFailure)throw "Local save failed. Verified connection retained for retry.";
            if(args.candidateId!=="fixture-verified-endpoint")throw "Verified candidate unavailable";
            const saved={id:"55555555-5555-4555-8555-555555555555",revision:"ssh",name:"Fixture Alpha (SSH 52022)",host:"alpha.invalid",username:"tester",port:52022,identityFile:"/fixture/.ssh/fixture-key",passwordAllowed:false};
            if(!profiles.some(profile=>profile.id===saved.id))profiles.push(saved);
            return {profile:saved,connectionId:"verified-ssh-connection"};
          }
          if(cmd==="ssh_database_list") {
            if ((window as any).__databaseListFailure) throw "Cannot list databases. Check credentials and client tools.";
            return {databases:["app","analytics"],engineId:"fixture-engine",imageId:"sha256:fixture",startedAt:"fixture-start"};
          }
          if(cmd==="ssh_database_backup") {
            (window as any).__databaseBackupSelection={container:args.request.container,engine:args.request.engine,database:args.request.database};
            args.progress.onmessage({bytes:4096});
            if ((window as any).__databaseBackupFailure) throw "Backup failed. No complete backup was saved.";
            if ((window as any).__holdDatabaseBackup) return new Promise((resolve,reject)=>{(window as any).__cancelDatabaseBackup=()=>reject("Database operation canceled. No complete backup was saved.");});
            return {bytes:4096,sha256:"b".repeat(64),destination:"/fixture/backups/app.dump"};
          }
          if(cmd==="ssh_database_cancel") { (window as any).__cancelDatabaseBackup?.(); return null; }
          if(cmd==="ssh_docker_query"){
            if(args.query==="list" && (window as any).__failDockerList)throw "Container inventory unavailable.";

            const id="a".repeat(64),secondId="b".repeat(64);
            const data=args.query==="list"?[
              {id,name:"web",image:"nginx:stable",state:webState,status:webState==="running"?"Up 2 hours (healthy)":"Exited (0)",ports:"8080->80/tcp",project:"website",service:"web"},
              {id:secondId,name:"worker",image:"worker:1",state:"exited",status:"Exited (0)",ports:"",project:"website",service:"worker"},
              {id:"c".repeat(64),name:"standalone",image:"worker:1",state:"running",status:"Up 1 hour",ports:"",project:"",service:""}
            ]:args.query==="details"?[{
              id:args.container,name:args.container===id?"/web":"/worker",image:"nginx:stable",status:args.container===id?webState:"exited",started:"2026-10-31T00:00:00Z",restarts:0,health:"healthy",restartPolicy:"unless-stopped",networkMode:"website_default",privileged:false,mounts:[{Type:"volume",Source:"/fixture/html",Destination:"/usr/share/nginx/html",RW:false}],environment:["DATABASE_PASSWORD","PORT",null]
            }]:[{id:args.container,cpu:"1.25%",memory:"12MiB / 1GiB",memoryPercent:"1.2%",network:"1MB / 2MB",disk:"3MB / 0B",pids:"4"}];
            return {data,command:"docker projected fixture",lifecycleEnabled:false};
          }
          if (cmd === "ssh_monitor_describe") return "exec python3 -I -S -B -u -c '# bounded live sampler fixture'";
          if (cmd === "ssh_monitor_start") {
            if ((window as any).__monitorFailures > 0) {
              (window as any).__monitorFailures--;
              throw new Error("Fixture sampler failure.");
            }
            const id = crypto.randomUUID();
            const stream = {output: args.output, sequence: 0, timer: undefined as ReturnType<typeof setInterval> | undefined, pending: false};
            streams.set(id, stream);
            const emit = () => {
              if (!streams.has(id) || stream.pending) return;
              stream.pending = true;
              const sequence = ++stream.sequence;
              stream.output.onmessage({type: "metrics", id, sequence, sample: {
                uptime: 1000 + sequence * args.intervalSeconds,
                cpuTotal: 10000 + sequence * 100, cpuIdle: 5000 + sequence * 50,
                memoryTotal: 8589934592, memoryAvailable: 4294967296, swapTotal: 0, swapFree: 0,
                networkInterface: "eth0", networkReceived: 1000 + sequence * 1000, networkSent: 2000 + sequence * 500,
                diskRead: 10000 + sequence * 2000, diskWritten: 20000 + sequence * 3000,
                capacity: {total: 107374182400, free: 64424509440, available: 59055800320}, capacityAge: sequence
              }});
            };
            setTimeout(emit, 20);
            stream.timer = setInterval(emit, args.intervalSeconds * 1000);
            return {id, command: "exec python3 -I -S -B -u -c '# bounded live sampler fixture'"};
          }
          if (cmd === "ssh_stream_ack") {
            const stream = streams.get(args.id);
            if (stream?.sequence === args.sequence) stream.pending = false;
          }
          if (cmd === "ssh_inspection_describe") return "uname -m";
          if(cmd==="ssh_action_review"&&args.action.type==="dockerFollow")return {id:"docker-log-plan",command:"timeout -k 2s 55s docker logs --follow --tail 200 -- "+args.action.container,purpose:"Follow logs",serverName:"Fixture Alpha"};
          if(cmd==="ssh_action_execute"&&args.planId==="docker-log-plan"){
            const id=crypto.randomUUID();
            streams.set(id,{output:args.output,sequence:1});
            setTimeout(()=>args.output.onmessage({type:"data",id,sequence:1,data:Array.from(new TextEncoder().encode("fixture application ready\n"))}),20);
            return id;
          }
          if (cmd === "ssh_action_review") return { id: crypto.randomUUID(), profileId: args.profileId, serverName: profiles.find((p) => p.id === args.profileId)?.name, address: "tester@alpha.invalid:22", command: "sudo -S -p '[VPS Pilot sudo password] ' -- /usr/sbin/ufw status numbered", purpose: "Read UFW status. No rules change.", privileged: true, expiresInSeconds: 120, evidence: null };
          if (["ssh_terminal_open", "ssh_inspection_run", "ssh_action_execute"].includes(cmd)) {
            const id = crypto.randomUUID();
            const output = args.output;
            streams.set(id, { output, sequence: 1 });
            if (cmd === "ssh_inspection_run" && (window as any).__holdInspections) return { id, command: "uname -m" };
            setTimeout(() => {
              if (!streams.has(id)) return;
              const text = cmd === "ssh_terminal_open" ? `${args.profileId} shell ready\r\n` : "=== Architecture ===\nx86_64\n";
              output.onmessage({ type: "data", id, sequence: 1, data: Array.from(new TextEncoder().encode(text)) });
              if (cmd !== "ssh_terminal_open") {
                const report = args.kind === "firewall" && (window as any).__ufwNeedsSudo
                  ? { overview: null, sections: [{ title: "Firewall rules", columns: [], rows: [], state: "unavailable", message: "Permission needed", truncated: false }] }
                  : (reports as any)[args.kind ?? "firewall"];
                output.onmessage({ type: "inspection", id, report });
                streams.delete(id); output.onmessage({ type: "closed", id, code: 0, message: "Completed." });
              }
            }, 20);
            return cmd === "ssh_inspection_run" ? { id, command: "uname -m" } : id;
          }
          if (cmd === "ssh_terminal_input") {
            const stream = streams.get(args.id);
            if (stream) stream.output.onmessage({ type: "data", id: args.id, sequence: ++stream.sequence, data: args.data });
          }
          if (cmd === "ssh_stream_close") {
            const stream = streams.get(args.id);
            clearInterval(stream?.timer);
            streams.delete(args.id);
            stream?.output.onmessage({ type: "closed", id: args.id, code: null, message: "Session closed." });
          }
          return null;
        },
      },
    });
  }, { first, second, reports });
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true })).toBeVisible({timeout:15000});
});

test("restoring VPS tabs does not connect or open terminals; inspection stays server-bound", async ({ page }) => {
  const initial = await page.evaluate(() => (window as any).__calls);
  expect(initial.some((call: any) => ["ssh_connect", "ssh_terminal_open", "ssh_inspection_run"].includes(call.cmd))).toBe(false);
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  await page.getByRole("button", { name: "Show command console", exact: true }).click();
  await expect(page.getByText("Technical details", { exact: true })).toBeVisible();
  await expect(page.getByText("Exact command", { exact: true })).toBeHidden();
  await page.getByText("Technical details", { exact: true }).click();
  await expect(page.getByText("Exact command", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: /Fixture Beta/ }).click();
  await expect(page.getByRole("navigation", { name: "Fixture Beta tools", exact: true })).toBeVisible();
  await expect(page.getByText("No inspection yet.", { exact: false })).toBeVisible();
  const inspections = await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_inspection_run"));
  expect(inspections).toEqual([{ cmd: "ssh_inspection_run", profileId: first }]);
});

test("server tools load snapshots on entry", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools" });
  await expect(nav.getByRole("button", { name: "Server helper", exact: true })).toHaveCount(0);
  for (const [tool, evidence] of [
    ["Services", "app.service"],
    ["Network", "eth0"],
    ["Processes", "worker"],
    ["UFW Firewall", "22/tcp"],
  ]) {
    await nav.getByRole("button", { name: tool, exact: true }).click();
    const inspection = page.getByRole("region", { name: `Fixture Alpha ${tool} inspection` });
    await expect(inspection.getByText(evidence, { exact: true })).toBeVisible();
  }
  await nav.getByRole("button", { name: "PM2", exact: true }).click();
  await expect(page.getByRole("region", { name: "PM2", exact: true }).getByText("web", { exact: true })).toBeVisible();
});

test("sudo rejection executes nothing; fresh approval runs only on its server without persistence", async ({ page }, testInfo) => {
  await page.evaluate(() => { (window as any).__ufwNeedsSudo = true; });
  await page.getByRole("navigation", { name: "Fixture Alpha tools" }).getByRole("button", { name: "UFW Firewall", exact: true }).click();
  await page.getByRole("button", { name: "Read UFW status", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Fixture Alpha");
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_action_execute"))).toEqual([]);
  await page.getByRole("button", { name: "Read UFW status", exact: true }).click();
  await page.getByLabel("Sudo password (when needed)").fill("disposable-ui-secret");
  await page.getByRole("button", { name: "Approve and run", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const firewall = page.getByRole("region", { name: "Fixture Alpha UFW Firewall inspection" });
  await expect(firewall.getByRole("status")).toContainText("Active");
  const rules = firewall.getByRole("table", { name: "UFW rules in evaluation order" });
  await expect(rules.getByRole("row").nth(1)).toContainText("22/tcp");
  await expect(rules.getByRole("row").nth(1)).toContainText("Incoming");
  await expect(firewall.getByText("Permission needed", { exact: true })).toHaveCount(0);
  const search = firewall.getByRole("textbox", { name: "Search firewall rules" });
  await search.fill("does not match");
  await expect(firewall.getByText("No rules match your search.")).toBeVisible();
  await search.clear();
  await firewall.screenshot({ path: testInfo.outputPath("ufw-approved.png"), animations: "disabled" });
  await page.setViewportSize({ width: 430, height: 900 });
  await expect(rules).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole("button", { name: "Show command console", exact: true }).click();
  await expect(page.getByRole("region", { name: "Fixture Alpha command console" })).toContainText("Completed.");
  const executions = await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_action_execute"));
  expect(executions).toEqual([{ cmd: "ssh_action_execute", profileId: first }]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("disposable-ui-secret");
});

test("live terminals survive navigation, require close confirmation, and restore without opening SSH", async ({ page }, testInfo) => {
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools" });
  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  await page.getByRole("button", { name: "New shell", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await nav.getByRole("button", { name: "Overview", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Overview",exact:true}).click();
  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  expect((await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_terminal_open"))).length).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("live-terminals.png") });
  await page.getByRole("button", { name: "Close active session", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("can interrupt");
  await page.getByRole("button", { name: "Keep session", exact: true }).click();
  await page.reload();
  await page.getByRole("navigation", { name: "Fixture Alpha tools" }).getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start shell on Fixture Alpha", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_terminal_open"))).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("shell ready");
});

test("narrow real workspaces keep terminal and inspection controls accessible", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 430, height: 900 });
  await expect(page.getByRole("button", { name: "Inspect", exact: true })).toBeVisible();
  const trigger = page.getByRole("button", { name: "Toggle tool sidebar", exact: true });
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true });
  await expect(nav.getByRole("button", { name: "Terminal", exact: true })).toBeVisible();
  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(page.getByRole("button", { name: "New shell", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Show command console", exact: true }).click();
  const drawerBounds = await page.getByRole("region", { name: "Fixture Alpha command console" }).boundingBox();
  expect(drawerBounds && drawerBounds.y + drawerBounds.height <= 900).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("narrow-terminals.png") });
});


test("open VPS tabs keep one sampler each across navigation and pause only with the app", async ({ page }) => {
  const starts=()=>page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_monitor_start"));
  const closes=()=>page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_stream_close"));
  await expect.poll(async()=>(await starts()).length).toBe(2);
  expect((await starts()).map((call:any)=>call.profileId).sort()).toEqual([first,second]);
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Network",exact:true}).click();
  await page.getByRole("tab",{name:/Fixture Beta/}).click();
  await expect(page.getByRole("button",{name:"CPU live metrics details"})).toContainText("50.0%");
  await page.getByRole("tab",{name:/Fixture Alpha/}).click();
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  expect((await starts()).length).toBe(2);
  expect((await closes()).length).toBe(0);
  expect(await page.evaluate(()=>(window as any).__calls.some((call:any)=>["ssh_connect","ssh_disconnect","ssh_inspection_run"].includes(call.cmd)))).toBe(false);
  await page.evaluate(()=>{
    Object.defineProperty(document,"visibilityState",{get:()=>"hidden",configurable:true});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(async()=>(await closes()).length).toBe(2);
  await page.clock.fastForward(5100);
  expect((await starts()).length).toBe(2);
  await page.evaluate(()=>{
    Object.defineProperty(document,"visibilityState",{get:()=>"visible",configurable:true});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(async()=>(await starts()).length).toBe(4);
  await page.getByRole("button",{name:"Close Fixture Beta SSH tab",exact:true}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Disconnect and close",exact:true}).click();
  await expect.poll(async()=>(await closes()).filter((call:any)=>call.profileId===second).length).toBe(2);
  expect((await closes()).filter((call:any)=>call.profileId===first).length).toBe(1);
  await page.clock.fastForward(5100);
  expect((await starts()).length).toBe(4);
});

test("production UI exposes read-only service operations", async ({ page }) => {
  await page.getByRole("navigation", { name: "Fixture Alpha tools" }).getByRole("button", { name: "Services", exact: true }).click();
  await expect(page.getByText("Read-only mode:", { exact: false })).toBeVisible();
  await page.getByRole("combobox", { name: "Service operation" }).click();
  await expect(page.getByRole("option", { name: "restart", exact: true })).toBeDisabled();
  await expect(page.getByRole("option", { name: "Read logs", exact: true })).toBeEnabled();
});


test("structured overview keeps raw output in the bottom drawer and connection details collapsed", async ({ page }, testInfo) => {
  const workspace = page.getByRole("tabpanel");
  await expect(workspace.getByText("SSH agent / default keys", { exact: true })).toBeHidden();
  await workspace.locator('summary[aria-label="Connection details"]').click();
  await expect(workspace.getByText("SSH agent / default keys", { exact: true })).toBeVisible();
  await workspace.locator('summary[aria-label="Connection details"]').click();
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect(page.getByRole("meter", { name: "Memory", exact: true })).toHaveAttribute("value", "50");
  await expect(page.getByRole("region", { name: "Filesystems", exact: true })).toContainText("40 GiB");
  await expect(page.getByRole("main").locator("pre")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("structured-overview.png") });
  const consolePanel = page.getByRole("region", { name: "Fixture Alpha command console" });
  await expect(consolePanel).toContainText("Overview inspection");
  await page.getByRole("button", { name: "Show command console", exact: true }).click();
  await expect(consolePanel.getByText("Technical details", { exact: true })).toBeVisible();
  await expect(consolePanel.getByText("uname -m", { exact: true })).toBeHidden();
  await consolePanel.getByText("Technical details", { exact: true }).click();
  await expect(consolePanel.getByText("uname -m", { exact: true })).toBeVisible();
  await expect(consolePanel).toContainText("uname -m");
  await expect(consolePanel).toContainText("x86_64");
  await page.getByRole("navigation", { name: "Fixture Alpha tools" }).getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(consolePanel).toContainText("uname -m");
  await page.getByRole("tab", { name: /Fixture Beta/ }).click();
  await expect(page.getByRole("region", { name: "Fixture Beta command console" })).toContainText("Actions (0)");
  await expect(page.getByRole("region", { name: "Fixture Beta command console" })).not.toContainText("Overview inspection");
  await page.getByRole("tab", { name: /Fixture Alpha/ }).click();
  await expect(consolePanel).toContainText("uname -m");
  await page.screenshot({ path: testInfo.outputPath("persistent-console.png") });
});

test("Docker diagnostics and other inspections render application tables", async ({ page }, testInfo) => {
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools" });
  await nav.getByRole("button", { name: "Docker", exact: true }).click();
  await page.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Diagnostics",exact:true}).click();
  const containers = page.getByRole("region", { name: "Containers", exact: true });
  await expect(containers).toContainText("web-00");
  await expect(containers.getByRole("row")).toHaveCount(26);
  await containers.getByRole("button", { name: "Next", exact: true }).click();
  await expect(containers).toContainText("web-29");
  await containers.getByRole("textbox", { name: "Search Containers" }).fill("web-07");
  await expect(containers.getByRole("row")).toHaveCount(2);
  await expect(containers).toContainText("web-07");
  await page.screenshot({ path: testInfo.outputPath("docker-content.png") });
  for (const tool of ["Services", "Network"]) {
    await nav.getByRole("button", { name: tool, exact: true }).click();
    await expect(page.getByRole("main").getByRole("table").first()).toBeVisible();
    await expect(page.getByRole("main").locator("pre")).toHaveCount(0);
  }
  await nav.getByRole("button", { name: "Processes", exact: true }).click();
  const processes = page.getByRole("region", { name: "Processes", exact: true });
  await processes.getByRole("button", { name: "CPU %", exact: true }).click();
  await processes.getByRole("button", { name: "CPU %", exact: true }).click();
  await expect(processes.getByRole("row").nth(1)).toContainText("server");
});

test("drawer can cancel running commands and coalesces monitoring separately", async ({ page }) => {
  await page.evaluate(() => { (window as any).__holdInspections = true; });
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  await page.getByRole("button", { name: "Show command console", exact: true }).click();
  await page.getByRole("button", { name: "Cancel command", exact: true }).click();
  await expect(page.getByRole("region", { name: "Fixture Alpha command console" })).toContainText("Cancelled.");
  await page.evaluate(() => { (window as any).__holdInspections = false; });
  await expect(page.getByRole("button", {name: "Monitoring (1)", exact: true})).toBeVisible();
  await page.getByRole("button", {name: "Monitoring (1)", exact: true}).click();
  await expect(page.getByRole("group", {name: "Recent commands"}).getByRole("button")).toHaveCount(1);
  const monitorConsole=page.getByRole("region", {name: "Fixture Alpha command console"});
  await monitorConsole.getByText("Technical details", {exact: true}).click();
  await expect(monitorConsole).toContainText("exec python3");
  await page.getByRole("button", {name: "Cancel command", exact: true}).click();
  await page.getByRole("button", {name: "Settings", exact: true}).click();
  await expect(page.getByRole("checkbox", {name: "Enable live stats automatically"})).not.toBeChecked();
});

test("command console summarizes inspections, reveals technical output on demand, and persists size per server", async ({page}, testInfo) => {
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  await page.getByRole("button",{name:"Show command console",exact:true}).click();
  const consolePanel=page.getByRole("region",{name:"Fixture Alpha command console"});
  await expect(consolePanel).toContainText("Configuration inspection");
  const evidence=consolePanel.getByRole("list",{name:"Inspection evidence",exact:true});
  await expect(evidence.getByRole("listitem")).toHaveCount(8);
  await expect(evidence).toContainText("System");
  await expect(evidence).toContainText("Listening sockets");
  await expect(evidence).toContainText("Collected");
  await expect(evidence).toContainText("Incomplete");
  await expect(consolePanel.getByText("Exact command",{exact:true})).toBeHidden();
  await expect(consolePanel.getByText("Raw output",{exact:true})).toBeHidden();
  await page.screenshot({path:testInfo.outputPath("command-console-summary.png")});
  await consolePanel.getByText("Technical details",{exact:true}).click();
  await expect(consolePanel.getByText("Exact command",{exact:true})).toBeVisible();
  await expect(consolePanel).toContainText("python3 [fixed read-only configuration probe]");
  await expect(consolePanel.getByText("Raw output",{exact:true})).toBeVisible();
  await expect(consolePanel).toContainText("System: ready");
  await expect(consolePanel).toContainText("Security: partial");
  await page.screenshot({path:testInfo.outputPath("command-console-technical.png")});
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);

  const content=page.locator(`#command-console-${first}`);
  const separator=consolePanel.getByRole("separator",{name:"Resize command console",exact:true});
  await expect(separator).toHaveAttribute("aria-valuemin","144");
  await expect(separator).toHaveAttribute("aria-valuemax","540");
  await expect(separator).toHaveAttribute("aria-valuenow","280");
  await separator.focus();
  await page.keyboard.press("Home");
  await expect(separator).toHaveAttribute("aria-valuenow","144");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(separator).toHaveAttribute("aria-valuenow","192");
  const box=await separator.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x+box!.width/2,box!.y+box!.height/2);
  await page.mouse.down();
  await page.mouse.move(box!.x+box!.width/2,box!.y-80,{steps:4});
  await page.mouse.up();
  const dragged=Number(await separator.getAttribute("aria-valuenow"));
  expect(dragged).toBeGreaterThan(192);
  await expect(separator).toHaveAttribute("aria-valuenow",String(dragged));
  expect((await content.boundingBox())?.height).toBeCloseTo(dragged,0);
  await page.screenshot({path:testInfo.outputPath("command-console-resized.png")});
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);

  const key=`vps-pilot:command-console:v1:${first}`;
  await page.getByRole("button",{name:"Hide command console",exact:true}).click();
  await page.clock.fastForward(250);
  await expect.poll(()=>page.evaluate(k=>JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k],key)).toBeTruthy();
  const stored=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),key);
  expect(stored).toEqual({version:1,expanded:false,height:dragged});
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("python3 [fixed");
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("fixturePublicFingerprint");
  await page.reload();
  await expect(page.getByRole("button",{name:"Show command console",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Show command console",exact:true}).click();
  await page.clock.fastForward(250);
  await expect(separator).toHaveAttribute("aria-valuenow",String(dragged));
  expect((await content.boundingBox())?.height).toBeCloseTo(dragged,0);

  await page.getByRole("tab",{name:/Fixture Beta/}).click();
  await expect(page.getByRole("button",{name:"Show command console",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Show command console",exact:true}).click();
  const betaSeparator=page.getByRole("region",{name:"Fixture Beta command console"}).getByRole("separator",{name:"Resize command console",exact:true});
  await expect(betaSeparator).toHaveAttribute("aria-valuenow","280");
  await page.getByRole("tab",{name:/Fixture Alpha/}).click();
  await expect(page.getByRole("button",{name:"Hide command console",exact:true})).toBeVisible();
  await expect(separator).toHaveAttribute("aria-valuenow",String(dragged));

  await page.setViewportSize({width:800,height:600});
  const panel=await consolePanel.boundingBox();
  expect(panel && panel.y+panel.height<=600).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.setViewportSize({width:400,height:400});
  await expect(separator).toHaveAttribute("aria-valuenow","240");
  expect((await content.boundingBox())?.height).toBeCloseTo(240,0);
  await page.setViewportSize({width:640,height:800});
  await expect(separator).toHaveAttribute("aria-valuenow",String(dragged));
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("command-console-640.png")});
});

test("command console resizing starts from visible height while window shrink keeps the stored preference", async ({page}) => {
  const consolePanel=page.getByRole("region",{name:"Fixture Alpha command console"});
  const separator=consolePanel.getByRole("separator",{name:"Resize command console",exact:true});
  const content=page.locator(`#command-console-${first}`);
  const alphaKey=`vps-pilot:command-console:v1:${first}`;
  const betaKey=`vps-pilot:command-console:v1:${second}`;
  const stored=async(key:string)=>page.evaluate(k=>{
    const raw=JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k];
    return raw?JSON.parse(raw):null;
  },key);

  await page.setViewportSize({width:1366,height:1200});
  await page.getByRole("button",{name:"Show command console",exact:true}).click();
  await expect(separator).toHaveAttribute("aria-valuemin","144");
  await expect(separator).toHaveAttribute("aria-valuemax","600");
  await expect(separator).toHaveAttribute("aria-valuenow","280");
  await separator.focus();
  await page.keyboard.press("End");
  await expect(separator).toHaveAttribute("aria-valuenow","600");
  expect((await content.boundingBox())?.height).toBeCloseTo(600,0);
  await page.clock.fastForward(250);
  await expect.poll(async()=>(await stored(alphaKey))?.height).toBe(600);

  // Shrinking the window alone keeps the stored 600 but exposes the real 360.
  await page.setViewportSize({width:800,height:600});
  await expect(separator).toHaveAttribute("aria-valuemax","360");
  await expect(separator).toHaveAttribute("aria-valuenow","360");
  expect((await content.boundingBox())?.height).toBeCloseTo(360,0);
  expect((await stored(alphaKey))?.height).toBe(600);

  await separator.focus();
  await page.keyboard.press("ArrowDown");
  await expect(separator).toHaveAttribute("aria-valuenow","336");
  expect((await content.boundingBox())?.height).toBeCloseTo(336,0);
  await page.clock.fastForward(250);
  await expect.poll(async()=>(await stored(alphaKey))?.height).toBe(336);

  await page.setViewportSize({width:1366,height:1200});
  await expect(separator).toHaveAttribute("aria-valuenow","336");
  await separator.focus();
  await page.keyboard.press("End");
  await expect(separator).toHaveAttribute("aria-valuenow","600");
  await page.clock.fastForward(250);
  await expect.poll(async()=>(await stored(alphaKey))?.height).toBe(600);

  // A pointer drag down also starts from the visible 360, without a dead zone.
  await page.setViewportSize({width:800,height:600});
  await expect(separator).toHaveAttribute("aria-valuenow","360");
  const box=await separator.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x+box!.width/2,box!.y+box!.height/2);
  await page.mouse.down();
  await page.mouse.move(box!.x+box!.width/2,box!.y+box!.height/2+24,{steps:2});
  await page.mouse.up();
  await expect(separator).toHaveAttribute("aria-valuenow","336");
  expect((await content.boundingBox())?.height).toBeCloseTo(336,0);
  await page.clock.fastForward(250);
  await expect.poll(async()=>(await stored(alphaKey))?.height).toBe(336);

  await page.getByRole("tab",{name:/Fixture Beta/}).click();
  expect(await page.evaluate(k=>JSON.stringify(localStorage.getItem("__fixture_documents")??"").includes(k),betaKey)).toBe(false);
  await page.getByRole("button",{name:"Show command console",exact:true}).click();
  const betaSeparator=page.getByRole("region",{name:"Fixture Beta command console"}).getByRole("separator",{name:"Resize command console",exact:true});
  await expect(betaSeparator).toHaveAttribute("aria-valuenow","280");
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>["ssh_connect","ssh_terminal_open","ssh_inspection_run","ssh_configuration_snapshot"].includes(c.cmd)))).toHaveLength(0);
});

test("compact resource badges show themed tooltips and cached floating details", async ({page}, testInfo) => {
  const bar = page.getByRole("region", {name: "Live server metrics"});
  const header = page.getByRole("tabpanel").getByRole("banner");
  await expect(page.getByRole("region", {name: "Server stats footer",exact:true}).getByRole("region", {name: "Live server metrics"})).toBeVisible();
  await expect(header).not.toContainText("tester@alpha.invalid:22");
  const name = page.getByRole("tab",{name:/Fixture Alpha/}).getByText("Fixture Alpha",{exact:true});
  await name.hover();
  await expect(page.getByRole("tooltip")).toContainText("tester@alpha.invalid:22");
  const network = bar.getByRole("button", {name: "Network live metrics details"});
  const beforeWidths = await bar.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
  await expect(network).toContainText("↓ 1,000 B/s");
  await expect(network).toContainText("↑ 500 B/s");
  const afterWidths = await bar.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
  expect(afterWidths).toEqual(beforeWidths);
  await expect(bar.getByRole("button", {name: "RAM live metrics details"})).toContainText("50.0%");
  const cpu = bar.getByRole("button", {name: "CPU live metrics details"});
  await expect(cpu).toContainText("50.0%");
  await cpu.hover();
  await expect(page.getByRole("tooltip")).toContainText("CPU:");
  await cpu.click();
  const popup = page.getByRole("dialog", {name: "Live resource usage"});
  await expect(popup).toContainText("Capacity cached for 60s");
  await expect(popup.getByRole("img", {name: "CPU history, measured samples only"})).toBeVisible();
  expect(await page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === "ssh_monitor_start" && c.profileId === "11111111-1111-4111-8111-111111111111").length)).toBe(1);
  await page.screenshot({path: testInfo.outputPath("live-metrics-popover.png")});
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await page.getByRole("button", {name: "Settings", exact: true}).click();
  await page.getByRole("button", {name: "5 seconds", exact: true}).click();
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Overview",exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === "ssh_monitor_start").at(-1)?.intervalSeconds)).toBe(5);
  await page.setViewportSize({width: 430, height: 900});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await bar.getByRole("button", {name: "RAM live metrics details"}).click();
  await expect(page.getByRole("dialog", {name: "Live resource usage"})).toBeVisible();
  await page.screenshot({path: testInfo.outputPath("live-metrics-mobile.png")});
});

test("failed monitoring backs off and disabling in Settings cancels retries", async ({page}) => {
  await page.getByRole("button", {name: "Settings", exact: true}).click();
  await page.getByRole("checkbox", {name: "Enable live stats automatically"}).uncheck();
  await page.evaluate(() => { (window as any).__monitorFailures = 4; (window as any).__calls.length = 0; });
  await page.getByRole("checkbox", {name: "Enable live stats automatically"}).check();
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Overview",exact:true}).click();
  await expect(page.getByRole("region", {name: "Live server metrics"})).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === "ssh_monitor_start").length)).toBe(2);
  await page.clock.fastForward(5100);
  await expect.poll(() => page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === "ssh_monitor_start").length)).toBe(4);
  await page.getByRole("button", {name: "Settings", exact: true}).click();
  await page.getByRole("checkbox", {name: "Enable live stats automatically"}).uncheck();
  await page.clock.fastForward(20100);
  expect(await page.evaluate(() => (window as any).__calls.filter((c: any) => c.cmd === "ssh_monitor_start").length)).toBe(4);
});

test("settings persist chosen stats and interval, with no per-sample database writes", async ({page}, testInfo) => {
  await page.getByRole("button", {name: "Settings", exact: true}).click();
  await page.getByRole("checkbox", {name: "CPU", exact: true}).uncheck();
  await page.getByRole("checkbox", {name: "Disk activity", exact: true}).uncheck();
  await page.getByRole("button", {name: "2 seconds", exact: true}).click();
  await expect(page.getByRole("main", {name: "Application settings"})).toContainText("Saved on this device");
  await page.screenshot({path:testInfo.outputPath("settings.png")});
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Overview",exact:true}).click();
  const bar=page.getByRole("region",{name:"Live server metrics"});
  await expect(bar.getByRole("button",{name:"CPU live metrics details"})).toHaveCount(0);
  await expect(bar.getByRole("button",{name:"RAM live metrics details"})).toBeVisible();
  const before=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="app_save_settings").length);
  await page.clock.fastForward(5100);
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="app_save_settings").length)).toBe(before);
  await page.reload();
  await expect(bar.getByRole("button",{name:"CPU live metrics details"})).toHaveCount(0);
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await expect(page.getByRole("checkbox",{name:"CPU",exact:true})).not.toBeChecked();
  await expect(page.getByRole("button",{name:"2 seconds",exact:true})).toHaveAttribute("aria-pressed","true");
  for(const label of ["RAM","Storage capacity","Network download and upload"]) await page.getByRole("checkbox",{name:label,exact:true}).uncheck();
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Overview",exact:true}).click();
  const count=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_monitor_start").length);
  await page.clock.fastForward(10100);
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_monitor_start").length)).toBe(count);
});

test("browser-style zoom shortcuts persist and reset without reaching terminal input", async ({page}) => {
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await page.locator(".xterm-helper-textarea").first().focus();
  const inputCount=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_terminal_input").length);
  await page.keyboard.press("Control+=");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_terminal_input").length)).toBe(inputCount);
  await expect.poll(()=>page.evaluate(()=>(window as any).__appliedZoom)).toBe(110);
  await page.reload();
  await expect.poll(()=>page.evaluate(()=>(window as any).__appliedZoom)).toBe(110);
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await expect(page.getByLabel("Zoom level")).toContainText("110%");
  await page.keyboard.press("Control+-");
  await expect(page.getByLabel("Zoom level")).toContainText("100%");
  await page.keyboard.press("Meta+=");
  await expect(page.getByLabel("Zoom level")).toContainText("110%");
  await page.keyboard.press("Control+0");
  await expect(page.getByLabel("Zoom level")).toContainText("100%");
});

test("local database save failure is visible and does not replace saved settings", async ({page}) => {
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  const before=await page.evaluate(()=>localStorage.getItem("__fixture_settings"));
  await page.evaluate(()=>{(window as any).__databaseSaveFailure=true;});
  await page.getByRole("button",{name:"5 seconds",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("Settings could not be saved");
  expect(await page.evaluate(()=>localStorage.getItem("__fixture_settings"))).toBe(before);
});

test("fleet organization and ordering persist and are searchable in the connection picker", async ({page},testInfo)=>{
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  const fleet=page.getByRole("main",{name:"Server fleet"});
  await fleet.getByRole("button",{name:"Move Fixture Beta earlier",exact:true}).click();
  await expect(fleet.getByRole("article").first()).toHaveAttribute("aria-label","Fixture Beta server");
  await page.clock.fastForward(300);
  await page.reload();
  await expect(page.getByRole("main",{name:"Server fleet"}).getByRole("article").first()).toHaveAttribute("aria-label","Fixture Beta server");
  await page.getByRole("button",{name:"Organize Fixture Alpha",exact:true}).click();
  const editor=page.getByRole("dialog",{name:"Organize Fixture Alpha"});
  await editor.getByLabel("Project grouping",{exact:true}).fill("Portal");
  await editor.getByLabel("Tags",{exact:true}).fill("api, eu-west");
  await editor.getByRole("combobox",{name:"Environment",exact:true}).click();
  await page.getByRole("option",{name:"Production",exact:true}).click();
  await editor.getByRole("checkbox",{name:"Favorite server"}).check();
  await editor.getByRole("button",{name:"Save organization",exact:true}).click();
  await expect(fleet.getByRole("region",{name:"Project Portal"})).toContainText("Fixture Alpha");
  await expect(fleet.getByRole("article",{name:"Fixture Alpha server"})).toContainText("production");
  await page.clock.fastForward(300);
  await page.reload();
  await expect(fleet.getByRole("region",{name:"Project Portal"})).toContainText("eu-west");
  await fleet.getByRole("button",{name:"Favorites only",exact:true}).click();
  await expect(fleet.getByRole("article")).toHaveCount(1);
  await fleet.getByRole("combobox",{name:"Filter environment"}).click();
  await page.getByRole("option",{name:"Staging",exact:true}).click();
  await expect(fleet.getByText("No servers match these filters.",{exact:true})).toBeVisible();
  await fleet.getByRole("combobox",{name:"Filter environment"}).click();
  await page.getByRole("option",{name:"Production",exact:true}).click();
  await expect(fleet.getByRole("article")).toHaveCount(1);
  await page.screenshot({path:testInfo.outputPath("fleet-home.png")});
  await page.getByRole("button",{name:"New VPS tab",exact:true}).click();
  await page.getByRole("textbox",{name:"Search connections",exact:true}).fill("Portal api");
  await expect(page.getByRole("button",{name:"Open Fixture Alpha",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Open Fixture Beta",exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__calls.some((call:any)=>["ssh_connect","ssh_save_profile","ssh_inspection_run"].includes(call.cmd)))).toBe(false);
});

test("workspace connection editor saves a new endpoint and chosen private key", async ({ page }) => {
  await page.evaluate(() => { (window as any).__configurationDisconnected = true; });
  await page.getByRole("button", { name: "Edit connection", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit connection" });
  await expect(editor.getByLabel("Port", { exact: true })).toHaveValue("22");
  await editor.getByLabel(/Host/).fill("203.0.113.40");
  await editor.getByLabel("Port", { exact: true }).fill("2222");
  await editor.getByRole("button", { name: "Choose key file" }).click();
  await expect(editor.getByLabel(/Private key/)).toHaveValue("/home/tester/.ssh/vps_fixture");
  await editor.getByRole("checkbox", { name: "Use SSH keys only" }).check();
  await editor.getByRole("button", { name: "Save connection" }).click();
  await expect(editor).toHaveCount(0);
  await page.getByRole("button", { name: "Edit connection", exact: true }).click();
  await expect(editor.getByLabel(/Host/)).toHaveValue("203.0.113.40");
  await expect(editor.getByLabel("Port", { exact: true })).toHaveValue("2222");
  await expect(editor.getByRole("checkbox", { name: "Use SSH keys only" })).toBeChecked();
  await expect(editor.getByLabel(/Private key/)).toHaveValue("/home/tester/.ssh/vps_fixture");
  expect(await page.evaluate(() => (window as any).__calls.some((call: any) => call.cmd === "ssh_connect"))).toBe(false);
});

test("renaming a server updates fleet cards and VPS tabs without reconnecting or remounting sessions",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  const terminalOpens=()=>page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_terminal_open").length);
  const opened=await terminalOpens();
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  const fleet=page.getByRole("main",{name:"Server fleet"});
  await fleet.getByRole("button",{name:"Organize Fixture Alpha",exact:true}).click();
  const editor=page.getByRole("dialog",{name:"Organize Fixture Alpha"});
  const name=editor.getByLabel("Server name",{exact:true});
  await expect(name).toHaveValue("Fixture Alpha");
  await name.fill("Production Web");
  await editor.getByRole("button",{name:"Save organization",exact:true}).click();
  await expect(editor).toHaveCount(0);
  await expect(fleet.getByRole("article",{name:"Production Web server",exact:true})).toBeVisible();
  await expect(page.getByRole("tab",{name:/Production Web/})).toBeVisible();
  await expect(page.getByRole("tab",{name:/Fixture Alpha/})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_save_profile"))).toHaveLength(1);
  await fleet.getByRole("article",{name:"Production Web server"}).getByRole("button",{name:"Open workspace",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  expect(await terminalOpens()).toBe(opened);
  expect(await page.evaluate(()=>(window as any).__calls.some((call:any)=>["ssh_connect","ssh_disconnect"].includes(call.cmd)))).toBe(false);
  await page.getByRole("tab",{name:/Production Web/}).getByText("Production Web",{exact:true}).hover();
  await expect(page.getByRole("tooltip")).toContainText("tester@alpha.invalid:22");
});

test("fleet project groups flow side by side and wrap without horizontal overflow",async({page},testInfo)=>{
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  const fleet=page.getByRole("main",{name:"Server fleet"});
  const assign=async(name:string,project:string)=>{
    await fleet.getByRole("button",{name:`Organize ${name}`,exact:true}).click();
    const editor=page.getByRole("dialog",{name:`Organize ${name}`});
    await editor.getByLabel("Project grouping",{exact:true}).fill(project);
    await editor.getByRole("button",{name:"Save organization",exact:true}).click();
    await expect(editor).toHaveCount(0);
  };
  const card=fleet.getByRole("article",{name:"Fixture Alpha server"});
  await expect(card).not.toContainText("alpha.invalid");
  await card.getByRole("button",{name:"Reveal server address"}).hover();
  await expect(card).toContainText("tester@alpha.invalid:22");
  await fleet.getByRole("heading",{name:"Server fleet",exact:true}).hover();
  await expect(card).not.toContainText("alpha.invalid");
  await card.getByRole("button",{name:"Reveal server address"}).focus();
  await expect(card).toContainText("tester@alpha.invalid:22");
  await assign("Fixture Alpha","Alpha group");
  await fleet.getByRole("button",{name:"Organize Fixture Beta",exact:true}).click();
  const suggestions=page.getByRole("dialog",{name:"Organize Fixture Beta"});
  await suggestions.getByRole("button",{name:"Alpha group",exact:true}).click();
  await expect(suggestions.getByLabel("Project grouping",{exact:true})).toHaveValue("Alpha group");
  await suggestions.getByLabel("Project grouping",{exact:true}).fill(" alpha GROUP ");
  await suggestions.getByRole("button",{name:"Save organization",exact:true}).click();
  await expect(fleet.getByRole("region",{name:"Project Alpha group"}).getByRole("article")).toHaveCount(2);
  await assign("Fixture Beta","Beta group");
  const alpha=fleet.getByRole("region",{name:"Project Alpha group"});
  const beta=fleet.getByRole("region",{name:"Project Beta group"});
  await expect(alpha).toBeVisible();
  await expect(beta).toBeVisible();
  const wideAlpha=await alpha.boundingBox();
  const wideBeta=await beta.boundingBox();
  expect(wideAlpha&&wideBeta).toBeTruthy();
  expect(Math.abs(wideAlpha!.y-wideBeta!.y)).toBeLessThan(2);
  expect(wideBeta!.x).toBeGreaterThan(wideAlpha!.x+wideAlpha!.width-1);
  await page.screenshot({path:testInfo.outputPath("fleet-groups-wide.png")});
  await page.setViewportSize({width:520,height:900});
  await expect.poll(async()=>{
    const a=await alpha.boundingBox();
    const b=await beta.boundingBox();
    return a&&b?Math.round(b.y-(a.y+a.height)):-1;
  }).toBeGreaterThanOrEqual(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("fleet-groups-narrow.png")});
});

test("fleet home preserves terminals, sampler identity and continuously advancing history",async({page})=>{
  await expect(page.getByRole("button",{name:"CPU live metrics details"})).toContainText("50.0%");
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await page.getByRole("button",{name:"CPU live metrics details",exact:true}).click();
  const chart=page.getByRole("dialog",{name:"Live resource usage"}).getByRole("img",{name:"CPU history, measured samples only"});
  const points=()=>chart.locator("polyline").evaluateAll(lines=>lines.reduce((sum,line)=>sum+(line.getAttribute("points")?.trim().split(/\s+/).filter(Boolean).length??0),0));
  const beforePoints=await points();
  await page.keyboard.press("Escape");
  const starts=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_monitor_start").length);
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  const fleet=page.getByRole("main",{name:"Server fleet"});
  await expect(fleet.getByRole("article",{name:"Fixture Alpha server"})).toContainText("Cached · last sampled");
  const timestamp=fleet.getByRole("article",{name:"Fixture Alpha server"}).locator("time");
  const beforeTime=await timestamp.getAttribute("datetime");
  await page.clock.runFor(2100);
  await expect.poll(()=>timestamp.getAttribute("datetime")).not.toBe(beforeTime);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_stream_close").length)).toBe(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_monitor_start").length)).toBe(starts);
  await fleet.getByRole("button",{name:"Favorite Fixture Alpha",exact:true}).click();
  await fleet.getByRole("article",{name:"Fixture Alpha server"}).getByRole("button",{name:"Open workspace",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_terminal_open").length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__calls.some((call:any)=>["ssh_connect","ssh_disconnect","ssh_inspection_run"].includes(call.cmd)))).toBe(false);
  await page.getByRole("button",{name:"CPU live metrics details",exact:true}).click();
  expect(await points()).toBeGreaterThan(beforePoints);
});

test("command palette opens an unopened server tool by keyboard without remote execution",async({page},testInfo)=>{
  await page.evaluate(first=>{
    const docs=JSON.parse(localStorage.getItem("__fixture_documents")??"{}");
    docs["vps-pilot:sample-workspace:v1"]=JSON.stringify({version:1,page:"server",openServerIds:[`remote:${first}`],activeServerId:`remote:${first}`,servers:{}});
    localStorage.setItem("__fixture_documents",JSON.stringify(docs));
  },first);
  await page.reload();
  await expect(page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true})).toBeVisible();
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await page.locator(".xterm-helper-textarea").first().focus();
  const inputs=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_terminal_input").length);
  await page.keyboard.press("Control+k");
  const palette=page.getByRole("dialog",{name:"Go to…",exact:true});
  await expect(palette.getByRole("combobox",{name:"Search servers and tools"})).toBeFocused();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_terminal_input").length)).toBe(inputs);
  await palette.getByRole("combobox").fill("Beta docker");
  await expect(palette.getByRole("option")).toHaveCount(1);
  await page.screenshot({path:testInfo.outputPath("command-palette.png")});
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page.getByRole("navigation",{name:"Fixture Beta tools"}).getByRole("button",{name:"Docker",exact:true})).toHaveAttribute("aria-current","page");
  expect(await page.evaluate(()=>(window as any).__calls.some((call:any)=>["ssh_connect","ssh_inspection_run"].includes(call.cmd)))).toBe(false);
  await page.keyboard.press("Meta+k");
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await palette.getByRole("combobox").fill("fleet home");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main",{name:"Server fleet"})).toBeVisible();
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("Files loads root automatically and preserves a reviewed CRLF draft through navigation without storing contents",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Files",exact:true}).click();
  const files=page.getByRole("region",{name:"Fixture Alpha files"});
  await expect(files.getByRole("heading",{name:"Files",exact:true})).toBeVisible();
  await expect(files.getByRole("button",{name:"home",exact:true})).toBeVisible();
  await files.getByRole("button",{name:"Edit folder path"}).click();
  await files.getByRole("textbox",{name:"Remote folder path"}).fill("/home/tester");
  await files.getByRole("button",{name:"Go",exact:true}).click();
  await files.getByRole("button",{name:"app.yaml",exact:true}).click();
  const editor=files.getByRole("textbox",{name:"Remote file editor",exact:true});
  await expect(editor).toContainText("port: 3000");
  await expect(files).toContainText("Matches last opened/saved version");
  await editor.fill("port: 4000");
  await expect(files).toContainText("Unsaved changes");
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  await page.getByRole("article",{name:"Fixture Alpha server"}).getByRole("button",{name:"Open workspace",exact:true}).click();
  await expect(editor).toContainText("port: 4000");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_file_read").length)).toBe(1);
  await files.getByRole("button",{name:"notes.txt",exact:true}).click();
  await page.getByRole("dialog",{name:"Discard unsaved changes?",exact:true}).getByRole("button",{name:"Keep editing",exact:true}).click();
  await expect(editor).toContainText("port: 4000");
  await editor.focus();
  await page.keyboard.press("Control+s");
  const review=page.getByRole("dialog",{name:"Review file changes",exact:true});
  await expect(review).toContainText("Fixture Alpha");
  await expect(review).toContainText("/home/tester/.vps-pilot-backup-fixture");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_file_commit").length)).toBe(0);
  await page.screenshot({path:testInfo.outputPath("file-change-preview.png")});
  await review.getByRole("button",{name:"Cancel",exact:true}).click();
  await files.getByRole("button",{name:"Review changes",exact:true}).click();
  await review.getByRole("button",{name:"Back up and save",exact:true}).click();
  await expect(files).toContainText("Matches last opened/saved version");
  await expect(files).toContainText("Saved. Backup:");
  expect(await page.evaluate(first=>(window as any).__fixtureRemoteFiles.get(`${first}:/home/tester/app.yaml`).content,first)).toBe("port: 4000");
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("port: 4000");
  await page.getByRole("button",{name:"Show command console",exact:true}).click();
  await expect(page.getByRole("region",{name:"Fixture Alpha command console"})).not.toContainText("port: 4000");
});

test("Files reports stale/save failures, retains drafts and never automatically retries a write",async({page})=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Files",exact:true}).click();
  const files=page.getByRole("region",{name:"Fixture Alpha files"});
  await files.getByRole("button",{name:"Edit folder path"}).click();
  await files.getByRole("textbox",{name:"Remote folder path"}).fill("/home/tester");
  await files.getByRole("button",{name:"Go",exact:true}).click();
  await files.getByRole("button",{name:"app.yaml",exact:true}).click();
  const editor=files.getByRole("textbox",{name:"Remote file editor"});
  await editor.fill("keep this unsaved draft");
  await page.evaluate(()=>{(window as any).__remoteFileChanged=true;});
  await files.getByRole("button",{name:"Review changes",exact:true}).click();
  await expect(files.getByRole("alert")).toContainText("changed since it was opened");
  await expect(editor).toContainText("keep this unsaved draft");
  await page.evaluate(()=>{(window as any).__remoteFileChanged=false;(window as any).__fileSaveFailure=true;});
  await files.getByRole("button",{name:"Review changes",exact:true}).click();
  await page.getByRole("dialog",{name:"Review file changes"}).getByRole("button",{name:"Back up and save",exact:true}).click();
  await expect(files.getByRole("alert")).toContainText("destination changed after review");
  await expect(editor).toContainText("keep this unsaved draft");
  await page.clock.fastForward(5100);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_file_commit").length)).toBe(1);
  expect(await page.evaluate(first=>(window as any).__fixtureRemoteFiles.get(`${first}:/home/tester/app.yaml`).content,first)).toBe("port: 3000\r\n");
});

test("Files transfers require upload review and buffers stay isolated between open VPS tabs",async({page},testInfo)=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Files",exact:true}).click();
  const alpha=page.getByRole("region",{name:"Fixture Alpha files"});
  await alpha.getByRole("button",{name:"Edit folder path"}).click();
  await alpha.getByRole("textbox",{name:"Remote folder path"}).fill("/home/tester");
  await alpha.getByRole("button",{name:"Go",exact:true}).click();
  await alpha.getByRole("button",{name:"Upload",exact:true}).click();
  const upload=page.getByRole("dialog",{name:"Review file upload",exact:true});
  await expect(upload).toContainText("/home/tester/upload.txt");
  await upload.getByRole("button",{name:"Cancel",exact:true}).click();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_file_commit").length)).toBe(0);
  await alpha.getByRole("button",{name:"Upload",exact:true}).click();
  await upload.getByRole("button",{name:"Confirm upload",exact:true}).click();
  await expect(alpha).toContainText("Uploaded new file.");
  await alpha.getByRole("button",{name:"app.yaml",exact:true}).click({button:"right"});
  await page.getByRole("menuitem",{name:"Download",exact:true}).click();
  await expect(alpha).toContainText("Downloaded to your chosen location.");
  await alpha.getByRole("button",{name:"app.yaml",exact:true}).click();
  await alpha.getByRole("textbox",{name:"Remote file editor"}).fill("alpha-only draft");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox",{name:"Search servers and tools"}).fill("Beta files");
  await page.keyboard.press("Enter");
  const beta=page.getByRole("region",{name:"Fixture Beta files"});
  await beta.getByRole("button",{name:"Edit folder path"}).click();
  await beta.getByRole("textbox",{name:"Remote folder path"}).fill("/home/tester");
  await beta.getByRole("button",{name:"Go",exact:true}).click();
  await beta.getByRole("button",{name:"app.yaml",exact:true}).click();
  await expect(beta.getByRole("textbox",{name:"Remote file editor"})).toContainText("port: 3000");
  await page.getByRole("tab",{name:/Fixture Alpha/}).click();
  await expect(alpha.getByRole("textbox",{name:"Remote file editor"})).toContainText("alpha-only draft");
  await page.screenshot({path:testInfo.outputPath("remote-files.png")});
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("alpha-only draft");
});

async function openFileManager(page:import("@playwright/test").Page){
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Files",exact:true}).click();
  const files=page.getByRole("region",{name:"Fixture Alpha files"});
  await expect(files.getByRole("button",{name:"home",exact:true})).toBeVisible();
  await files.getByRole("button",{name:"Edit folder path"}).click();
  await files.getByRole("textbox",{name:"Remote folder path"}).fill("/home/tester");
  await files.getByRole("button",{name:"Go",exact:true}).click();
  await expect(files.getByRole("button",{name:"app.yaml",exact:true})).toBeVisible();
  return files;
}
test("File manager loads hidden items, preserves listings and requests folder sizes only explicitly",async({page})=>{
  const files=await openFileManager(page);
  await expect(files.getByRole("button",{name:".env",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_files_size").length)).toBe(0);
  await expect(files.getByRole("button",{name:"Calculate",exact:true})).toHaveCount(0);
  await files.getByRole("button",{name:"assets",exact:true}).click({button:"right"});
  await page.getByRole("menuitem",{name:"View details",exact:true}).click();
  await files.getByRole("complementary",{name:"File details"}).getByRole("button",{name:"Calculate size",exact:true}).click();
  await expect(files).toContainText("1 KiB");
  const count=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_files_list").length);
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  await page.getByRole("article",{name:"Fixture Alpha server"}).getByRole("button",{name:"Open workspace",exact:true}).click();
  await expect(files.getByRole("button",{name:".env",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_files_list").length)).toBe(count);
  await files.getByRole("button",{name:"View options",exact:true}).click();
  await page.getByRole("menuitem",{name:"Hide hidden files",exact:true}).click();
  await expect(files.getByRole("button",{name:".env",exact:true})).toHaveCount(0);
});
test("File manager clipboard and folder creation require review, and delete offers restore",async({page})=>{
  const files=await openFileManager(page);
  await files.getByRole("checkbox",{name:"Select app.yaml",exact:true}).check();
  await files.getByRole("button",{name:"notes.txt",exact:true}).click({modifiers:["Control"]});
  await expect(files).toContainText("2 selected");
  await files.getByRole("button",{name:"Copy",exact:true}).click();
  await files.getByRole("button",{name:"File actions",exact:true}).click();
  await page.getByRole("menuitem",{name:"Paste",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Confirm copy",exact:true});
  await expect(review).toContainText("app.yaml");
  await review.getByRole("button",{name:"Cancel",exact:true}).click();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_files_execute_operation").length)).toBe(0);
  await files.getByRole("button",{name:"File actions",exact:true}).click();
  await page.getByRole("menuitem",{name:"Paste",exact:true}).click();
  await review.getByRole("button",{name:"Confirm copy",exact:true}).click();
  await expect(files.getByRole("button",{name:"app.yaml copy",exact:true})).toBeVisible();
  await files.getByRole("button",{name:"New folder",exact:true}).click();
  await page.getByRole("dialog",{name:"New folder",exact:true}).getByRole("textbox",{name:"Item name"}).fill("release-files");
  await page.getByRole("button",{name:"Review operation",exact:true}).click();
  await page.getByRole("dialog",{name:"Confirm create folder",exact:true}).getByRole("button",{name:"Confirm create folder",exact:true}).click();
  await expect(files.getByRole("button",{name:"release-files",exact:true})).toBeVisible();
  await files.getByRole("checkbox",{name:"Select notes.txt",exact:true}).check();
  await files.getByRole("button",{name:"Move to trash",exact:true}).click();
  const trash=page.getByRole("dialog",{name:"Confirm delete to trash",exact:true});
  await expect(trash).toContainText("private server trash");
  await trash.getByRole("button",{name:"Confirm delete to trash",exact:true}).click();
  await expect(files.getByRole("button",{name:"notes.txt",exact:true})).toHaveCount(0);
  await expect(files.getByRole("button",{name:"Restore deleted items",exact:true})).toBeEnabled();
});
test("File manager rectangle and range selection work and protected roots cannot be deleted",async({page},testInfo)=>{
  const files=await openFileManager(page);
  await files.getByRole("button",{name:"Grid view",exact:true}).click();
  const grid=files.getByRole("grid",{name:"Remote files"});
  await grid.scrollIntoViewIfNeeded();
  const bounds=(await grid.boundingBox())!;
  const rows=grid.locator("[data-file-path]");
  const firstBox=(await rows.nth(0).boundingBox())!;
  const secondBox=(await rows.nth(1).boundingBox())!;
  await page.mouse.move(bounds.x+3,bounds.y+bounds.height-8);
  await page.mouse.down();
  await page.mouse.move(secondBox.x+secondBox.width-3,firstBox.y+3,{steps:10});
  await expect(files.getByTestId("file-selection-rectangle")).toBeVisible();
  await page.mouse.up();
  await expect(grid.locator('[aria-selected="true"]')).toHaveCount(2);
  await rows.nth(0).click({modifiers:["Control"]});
  await rows.nth(2).click({modifiers:["Shift"]});
  await expect(grid.locator('[aria-selected="true"]')).toHaveCount(3);
  await page.screenshot({path:testInfo.outputPath("file-manager-grid.png")});
  await files.getByRole("button",{name:"Root /",exact:true}).click();
  await files.getByRole("button",{name:"etc",exact:true}).click({button:"right"});
  await expect(page.getByRole("menuitem",{name:"Move to trash",exact:true})).toBeDisabled();
  await expect(page.getByRole("menuitem",{name:"Cut",exact:true})).toBeDisabled();
});
test("File manager cancellation stops a running batch without disconnecting a VPS",async({page})=>{
  const files=await openFileManager(page);
  await files.getByRole("checkbox",{name:"Select app.yaml",exact:true}).check();
  await files.getByRole("checkbox",{name:"Select notes.txt",exact:true}).check();
  await files.getByRole("button",{name:"File actions",exact:true}).click();
  await page.getByRole("menuitem",{name:"Download ZIP",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Confirm download zip",exact:true});
  await expect(review).toContainText("/fixture/download.zip");
  await page.evaluate(()=>{(window as any).__holdFileOperation=true;});
  await review.getByRole("button",{name:"Confirm download zip",exact:true}).click();
  await files.getByRole("button",{name:"Cancel operation",exact:true}).click();
  await expect(files).toContainText("Operation cancelled");
  await expect(files.getByRole("button",{name:"app.yaml",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_disconnect").length)).toBe(0);
});

test("File manager context menus preserve selected items and distinguish background actions",async({page},testInfo)=>{
  const files=await openFileManager(page);
  await files.getByRole("checkbox",{name:"Select app.yaml",exact:true}).check();
  await files.getByRole("checkbox",{name:"Select notes.txt",exact:true}).check();
  await files.getByRole("button",{name:"notes.txt",exact:true}).click({button:"right"});
  await expect(page.getByRole("menuitem",{name:"Download ZIP",exact:true})).toBeVisible();
  await expect(page.getByRole("menuitem",{name:"View details",exact:true})).toBeDisabled();
  await expect(page.locator('[aria-label="Remote files"] [aria-selected="true"]')).toHaveCount(2);
  await page.keyboard.press("Escape");
  await files.getByRole("button",{name:".env",exact:true}).click({button:"right"});
  await expect(page.locator('[aria-label="Remote files"] [aria-selected="true"]')).toHaveCount(1);
  await page.getByRole("menuitem",{name:"View details",exact:true}).click();
  await expect(files.getByRole("complementary",{name:"File details"})).toContainText("/home/tester/.env");
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_file_read").length)).toBe(0);
  await files.getByRole("grid").click({button:"right",position:{x:5,y:5}});
  await expect(page.getByRole("menuitem",{name:"New folder",exact:true})).toBeVisible();
  await expect(page.getByRole("menuitem",{name:"View details",exact:true})).toHaveCount(0);
  await expect(page.locator('[aria-label="Remote files"] [aria-selected="true"]')).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath("file-manager-context.png")});
});
test("File manager single-click opening and overflow details preserve drafts on narrow screens",async({page},testInfo)=>{
  const files=await openFileManager(page);
  await files.getByRole("button",{name:"app.yaml",exact:true}).click();
  const editor=files.getByRole("textbox",{name:"Remote file editor",exact:true});
  await editor.fill("preserve this draft");
  await files.getByRole("checkbox",{name:"Select notes.txt",exact:true}).check();
  await files.getByRole("button",{name:"File actions",exact:true}).click();
  await page.getByRole("menuitem",{name:"View details",exact:true}).click();
  await expect(editor).not.toBeVisible();
  await expect(files.getByRole("complementary",{name:"File details"})).toContainText("/home/tester/notes.txt");
  await page.setViewportSize({width:720,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("file-manager-details.png")});
  await files.getByRole("button",{name:"Close file details",exact:true}).click();
  await expect(editor).toContainText("preserve this draft");
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_file_read").length)).toBe(1);
  await files.getByRole("button",{name:"assets",exact:true}).click();
  await expect(files.getByRole("grid")).toContainText("This folder is empty");
  await expect(editor).toContainText("preserve this draft");
});

test("Docker workspace loads automatically once, groups Compose and masks details",async({page})=>{
 const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
 await nav.getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await expect.poll(()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_query" && c.query==="list").length)).toBe(1);
 await expect(docker.getByRole("status",{name:"Container results"})).toContainText("Showing 3 of 3 containers");
 const filter=docker.getByRole("combobox",{name:"Container project filter"});
 await expect(filter).toContainText("All projects");
 await filter.click();
 await page.getByRole("option",{name:/website.*2 containers/}).click();
 await expect(filter).toContainText("website");
 await expect(docker.getByRole("button",{name:"worker",exact:true})).toBeVisible();
 await expect(docker.getByRole("button",{name:"standalone",exact:true})).toHaveCount(0);
 await filter.click();
 await page.getByRole("option",{name:"All projects",exact:true}).click();
 await expect(docker.getByRole("button",{name:"standalone",exact:true})).toBeVisible();
 await docker.getByRole("button",{name:"web",exact:true}).click();
 const detail=docker.getByRole("region",{name:"Container details",exact:true});
 await detail.getByText("Environment · values always masked",{exact:true}).click();
 await expect(detail).toContainText("DATABASE_PASSWORD=••••••");
 await detail.getByRole("button",{name:"Refresh resource snapshot",exact:true}).click();
 await expect(detail).toContainText("1.25%");
 await expect(detail.getByRole("button",{name:"Review start",exact:true})).toBeDisabled();
 await expect(detail.getByRole("button",{name:"Review stop",exact:true})).toBeEnabled();
 const queries=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_query").length);
 await page.getByRole("button",{name:"Fleet home",exact:true}).click();
 await page.getByRole("article",{name:"Fixture Alpha server"}).getByRole("button",{name:"Open workspace",exact:true}).click();
 await expect(detail).toContainText("DATABASE_PASSWORD");
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_query").length)).toBe(queries);
 expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("DATABASE_PASSWORD");
});
test("Docker logs require review and container terminals stay alive across navigation",async({page},testInfo)=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await expect(docker.getByRole("status",{name:"Container results"})).toContainText("Showing 3 of 3 containers");
 await docker.getByRole("button",{name:"web",exact:true}).click();
 await docker.getByRole("button",{name:"Review live logs",exact:true}).click();
 await page.getByRole("dialog",{name:"Follow container logs?",exact:true}).getByRole("button",{name:"Cancel",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_action_execute").length)).toBe(0);
 await docker.getByRole("button",{name:"Review live logs",exact:true}).click();
 await page.getByRole("dialog",{name:"Follow container logs?",exact:true}).getByRole("button",{name:"Follow logs",exact:true}).click();
 await expect(docker.getByRole("region",{name:"Container live logs",exact:true})).toContainText("fixture application ready");
 await docker.getByRole("button",{name:"Stop logs",exact:true}).click();
 await docker.getByRole("navigation",{name:"Container detail views"}).getByRole("button",{name:"Terminal",exact:true}).click();
 await docker.getByRole("button",{name:"Open container terminal",exact:true}).click();
 await expect(docker.getByRole("textbox",{name:"Fixture Alpha interactive terminal",exact:true})).toBeVisible();
 const count=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_open").length);
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_open").at(-1).container)).toBe("a".repeat(64));
 const closed=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_stream_close").length);
 await expect(docker.getByRole("complementary",{name:"Container inspector"})).toBeHidden();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_stream_close").length)).toBe(closed);
 await docker.getByRole("button",{name:"Open container details",exact:true}).click();
 await expect(docker.getByRole("textbox",{name:"Fixture Alpha interactive terminal",exact:true})).toBeVisible();
 await page.getByRole("button",{name:"Fleet home",exact:true}).click();
 await page.getByRole("article",{name:"Fixture Alpha server"}).getByRole("button",{name:"Open workspace",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_open").length)).toBe(count);
 await page.screenshot({path:testInfo.outputPath("docker-workspace.png")});
});

test("Docker cleanup defaults to eligible items, protects data and reviews a selected batch",async({page},testInfo)=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Cleanup",exact:true}).click();
 const cleanup=docker.getByRole("region",{name:"Docker cleanup",exact:true});
 await expect(cleanup.getByRole("checkbox",{name:"Select dangling-fixture",exact:true})).toBeVisible();
 await expect(cleanup.getByRole("checkbox",{name:"Select rollback-image",exact:true})).toHaveCount(0);
 await cleanup.getByRole("checkbox",{name:"Show protected items",exact:true}).check();
 await expect(cleanup.getByRole("checkbox",{name:"Select rollback-image",exact:true})).toBeDisabled();
 await page.screenshot({path:testInfo.outputPath("docker-cleanup-initial.png")});


 await cleanup.getByRole("button",{name:"Select eligible",exact:true}).click();
 await cleanup.getByRole("button",{name:"Review cleanup",exact:true}).click();
 const review=page.getByRole("dialog",{name:"Review Docker operation",exact:true});
 await expect(review).toContainText("dangling-fixture");
 await expect(review.getByRole("button",{name:"Remove selected",exact:true})).toBeDisabled();
 await review.getByRole("button",{name:"Cancel",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_execute").length)).toBe(0);
 await cleanup.getByRole("button",{name:"Review cleanup",exact:true}).click();
 await review.getByRole("textbox",{name:"Confirm cleanup resource name"}).fill("DELETE 1");
 await review.getByRole("button",{name:"Remove selected",exact:true}).click();
 await expect(cleanup.getByRole("region",{name:"Cleanup result",exact:true})).toContainText("Removed selected resources");
 await expect(cleanup.getByRole("checkbox",{name:"Select dangling-fixture",exact:true})).toHaveCount(0);
 await cleanup.getByText("Protected volumes (1)",{exact:true}).click();
 await expect(cleanup).toContainText("database-data");
 await page.screenshot({path:testInfo.outputPath("docker-cleanup.png")});
});

test("Docker lifecycle reviews refresh state and stale evidence is never retried",async({page})=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await expect(docker.getByRole("status",{name:"Container results"})).toContainText("Showing 3 of 3 containers");
 await docker.getByRole("button",{name:"web",exact:true}).click();
 await docker.getByRole("button",{name:"Review stop",exact:true}).click();
 const review=page.getByRole("dialog",{name:"Review Docker operation",exact:true});
 await review.getByRole("button",{name:"Confirm operation",exact:true}).click();
 await expect(docker.getByRole("button",{name:"Review stop",exact:true})).toBeDisabled();
 await expect(docker.getByRole("button",{name:"Review start",exact:true})).toBeEnabled();
 await docker.getByRole("button",{name:"Review start",exact:true}).click();
 await page.evaluate(()=>{(window as any).__dockerStale=true;});
 await review.getByRole("button",{name:"Confirm operation",exact:true}).click();
 await expect(docker.getByRole("alert")).toContainText("state changed");
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_execute").length)).toBe(2);
});

test("Compose deployment keeps secrets out of preview/history and blocks unsafe configuration",async({page})=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Run application",exact:true}).click();
 await docker.getByRole("button",{name:"Add environment variable",exact:true}).click();
 await docker.getByRole("textbox",{name:"Environment name 1",exact:true}).fill("PASSWORD");
 await docker.getByLabel("Environment value 1",{exact:true}).fill("docker-compose-secret-fixture");
 await docker.getByRole("button",{name:"Review application",exact:true}).click();
 const review=page.getByRole("dialog",{name:"Review Docker operation",exact:true});
 await expect(review).toContainText("PASSWORD");
 await expect(review).not.toContainText("docker-compose-secret-fixture");
 await review.getByRole("button",{name:"Run application",exact:true}).click();
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Activity",exact:true}).click();
 await expect(docker.getByRole("region",{name:"Docker operation history"})).toContainText("completed");
 expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("docker-compose-secret-fixture");
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Run application",exact:true}).click();
 await docker.getByRole("button",{name:"Use Compose file",exact:true}).click();
 await docker.getByRole("textbox",{name:"Compose YAML editor",exact:true}).fill("services:\n  app:\n    image: alpine:3.24\n    privileged: true\n");
 await docker.getByRole("button",{name:"Review application",exact:true}).click();
 await expect(review).toContainText("Host privileges are protected");
 await expect(review.getByRole("button",{name:"Run application",exact:true})).toBeDisabled();
});

test("Docker log search and pause do not start new server requests",async({page})=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await expect(docker.getByRole("status",{name:"Container results"})).toContainText("Showing 3 of 3 containers");
 await docker.getByRole("button",{name:"web",exact:true}).click();
 await docker.getByRole("button",{name:"Review live logs",exact:true}).click();
 await page.getByRole("dialog",{name:"Follow container logs?",exact:true}).getByRole("button",{name:"Follow logs",exact:true}).click();
 const logs=docker.getByRole("region",{name:"Container live logs",exact:true});
 await expect(logs).toContainText("fixture application ready");
 const requests=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>["ssh_docker_query","ssh_action_review","ssh_action_execute"].includes(c.cmd)).length);
 await logs.getByRole("textbox",{name:"Search container logs"}).fill("no matching text");
 await expect(logs).not.toContainText("fixture application ready");
 await logs.getByRole("button",{name:"Pause display",exact:true}).click();
 await logs.getByRole("textbox",{name:"Search container logs"}).fill("ready");
 await expect(logs).toContainText("fixture application ready");
 await logs.getByRole("button",{name:"Resume display",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>["ssh_docker_query","ssh_action_review","ssh_action_execute"].includes(c.cmd)).length)).toBe(requests);
});

test("Compose import requires confirmation and keeps file contents out of activity/persistence",async({page})=>{
 await page.evaluate(first=>{(window as any).__fixtureRemoteFiles.set(first+":/srv/my-app/compose.yaml",{content:"services:\n  app:\n    image: alpine:3.24\n    environment:\n      PASSWORD: explicit-compose-file-secret\n",revision:"1"});},first);
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Run application",exact:true}).click();
 await docker.getByRole("button",{name:"Use Compose file",exact:true}).click();
 await docker.getByRole("button",{name:"Load existing Compose file",exact:true}).click();
 const confirm=page.getByRole("dialog",{name:"Load Compose configuration?",exact:true});
 await expect(confirm).toContainText("may contain credentials");
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_file_read").length)).toBe(0);
 await confirm.getByRole("button",{name:"Load into editor",exact:true}).click();
 await expect(docker.getByRole("textbox",{name:"Compose YAML editor",exact:true})).toContainText("explicit-compose-file-secret");
 expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("explicit-compose-file-secret");
 await page.getByRole("button",{name:"Show command console",exact:true}).click();
 await expect(page.getByRole("region",{name:"Fixture Alpha command console",exact:true})).not.toContainText("explicit-compose-file-secret");
});


test("Docker layout keeps filters aligned, forms spaced and repeated server details out of the header",async({page},testInfo)=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await expect(docker.getByRole("status",{name:"Container results"})).toContainText("Showing 3 of 3 containers");
 const filter=await docker.getByRole("combobox",{name:"Container project filter"}).boundingBox();
 const search=await docker.getByRole("textbox",{name:"Search containers"}).boundingBox();
 const table=await docker.locator("table").first().boundingBox();
 expect(filter&&search&&table).toBeTruthy();
 expect(Math.abs(filter!.y-search!.y)).toBeLessThan(2);
 expect(search!.x-filter!.x-filter!.width).toBeGreaterThanOrEqual(12);
 expect(table!.y-search!.y-search!.height).toBeGreaterThanOrEqual(20);
 const header=page.getByRole("tabpanel").getByRole("banner");
 await expect(header).not.toContainText("Fixture Alpha");
 await expect(header).not.toContainText("Connected");
 const sidebar=page.getByRole("navigation",{name:"Fixture Alpha tools"});
 expect(await sidebar.evaluate(el=>getComputedStyle(el).scrollbarWidth)).toBe("none");
 await page.screenshot({path:testInfo.outputPath("docker-containers.png")});
 await docker.getByRole("button",{name:"Run application",exact:true}).click();
 await expect(docker.getByRole("group",{name:"Ports",exact:true})).toBeVisible();
 await docker.getByRole("checkbox",{name:"Update an existing application with this name and folder"}).check();
 await docker.getByRole("button",{name:"Review application",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__lastDockerUpdate)).toBe(true);
 await page.getByRole("dialog",{name:"Review Docker operation",exact:true}).getByRole("button",{name:"Cancel",exact:true}).click();
 await page.screenshot({path:testInfo.outputPath("docker-application.png")});
 await page.setViewportSize({width:480,height:900});
 const mobileFilter=await docker.getByRole("textbox",{name:"Deployment image"}).boundingBox();
 expect(mobileFilter!.x+mobileFilter!.width).toBeLessThanOrEqual(480);
});

test("Docker counts, filters and inspector stay separate without refreshing cached inventory",async({page},testInfo)=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await expect(docker.getByRole("status",{name:"Container results"})).toContainText("Showing 3 of 3 containers");
 await expect(docker.locator("table:visible")).toHaveCount(1);
 const results=docker.getByRole("status",{name:"Container results"});
 await expect(results).toContainText("Showing 3 of 3 containers");
 await expect(results).toContainText("1 Compose project");
 const filter=docker.getByRole("combobox",{name:"Container project filter"});
 const before=await filter.boundingBox();
 await filter.click();
 const popup=page.getByRole("listbox");
 await expect(popup).toBeVisible();
 await expect.poll(async()=>(await popup.boundingBox())!.width).toBeGreaterThanOrEqual(before!.width-1);
 await page.getByRole("option",{name:"Standalone containers",exact:true}).click();
 await expect(results).toContainText("Showing 1 of 3 containers");
 await docker.getByRole("combobox",{name:"Container state filter"}).click();
 await page.getByRole("option",{name:"Stopped",exact:true}).click();
 await expect(results).toContainText("Showing 0 of 3 containers");
 await docker.getByRole("button",{name:"Clear filters",exact:true}).click();
 await expect(results).toContainText("Showing 3 of 3 containers");
 const queries=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_query").length);
 await docker.getByRole("button",{name:"web",exact:true}).click();
 const inspector=docker.getByRole("complementary",{name:"Container inspector"});
 await expect(inspector).toBeVisible();
 const table=await docker.locator("table").first().boundingBox(),panel=await inspector.boundingBox();
 expect(panel!.x).toBeGreaterThan(table!.x+table!.width);
 await page.screenshot({path:testInfo.outputPath("docker-inspector.png")});
 await inspector.getByRole("navigation",{name:"Container detail views"}).getByRole("button",{name:"Logs",exact:true}).click();
 await expect(inspector.getByRole("button",{name:"Review live logs",exact:true})).toBeVisible();
 await inspector.getByRole("button",{name:"Close details",exact:true}).click();
 await expect(inspector).toBeHidden();
 await docker.getByRole("textbox",{name:"Search containers"}).fill("worker");
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Images",exact:true}).click();
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Containers",exact:true}).click();
 await expect(docker.getByRole("textbox",{name:"Search containers"})).toHaveValue("worker");
 // The standalone container also uses worker:1; search includes image names.
 await expect(results).toContainText("Showing 2 of 3 containers");
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_query").length)).toBe(queries+1);
 await page.setViewportSize({width:430,height:900});
 await docker.getByRole("button",{name:"worker",exact:true}).click();
 await expect(inspector).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:testInfo.outputPath("docker-inspector-mobile.png")});
});

test("Docker resource tabs load once, share cached inventory and refresh explicitly",async({page})=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await expect(docker.getByRole("status",{name:"Container results"})).toBeVisible();
 const tabs=docker.getByRole("navigation",{name:"Docker sections"});
 await tabs.getByRole("button",{name:"Images",exact:true}).click();
 await expect(docker.getByRole("button",{name:"Actions for dangling-fixture",exact:true})).toBeVisible();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_snapshot").length)).toBe(1);
 for(const tab of ["Volumes","Networks","Cleanup","Images"])await tabs.getByRole("button",{name:tab,exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_snapshot").length)).toBe(1);
 await docker.getByRole("region",{name:"Docker images",exact:true}).getByRole("button",{name:"Refresh",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_snapshot").length)).toBe(2);
 await tabs.getByRole("button",{name:"Containers",exact:true}).click();
 await docker.getByRole("button",{name:"Refresh containers",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_query"&&c.query==="list").length)).toBe(2);
});

test("failed automatic Docker loads wait for Refresh instead of retrying",async({page})=>{
 await page.evaluate(()=>{(window as any).__failDockerList=true;(window as any).__failDockerResources=true;});
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await expect(docker.getByRole("alert")).toContainText("Container inventory unavailable");
 await page.getByRole("button",{name:"Fleet home",exact:true}).click();
 await page.getByRole("article",{name:"Fixture Alpha server"}).getByRole("button",{name:"Open workspace",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_query").length)).toBe(1);
 await page.evaluate(()=>(window as any).__failDockerList=false);
 await docker.getByRole("button",{name:"Refresh containers",exact:true}).click();
 await expect(docker.getByRole("status",{name:"Container results"})).toBeVisible();
 const tabs=docker.getByRole("navigation",{name:"Docker sections"});
 await tabs.getByRole("button",{name:"Images",exact:true}).click();
 await expect(docker.getByRole("alert")).toContainText("Resource inventory unavailable");
 await tabs.getByRole("button",{name:"Networks",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_snapshot").length)).toBe(1);
 await page.evaluate(()=>(window as any).__failDockerResources=false);
 await docker.getByRole("region",{name:"Docker networks",exact:true}).getByRole("button",{name:"Refresh",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_snapshot").length)).toBe(2);
});

test("system prune is advanced, typed and blocked by protected resource evidence",async({page})=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Cleanup",exact:true}).click();
 const cleanup=docker.getByRole("region",{name:"Docker cleanup",exact:true});
 await cleanup.getByText("Advanced cleanup · Docker system prune",{exact:true}).click();
 const all=cleanup.getByRole("checkbox",{name:"Also remove unused tagged images (--all)",exact:true});
 await expect(all).not.toBeChecked();
 await cleanup.getByRole("button",{name:"Review system prune",exact:true}).click();
 const review=page.getByRole("dialog",{name:"Review Docker operation",exact:true});
 await expect(review).toContainText("No Docker dry run");
 await expect(review).not.toContainText("--volumes");
 await expect(review.getByRole("button",{name:"Run system prune",exact:true})).toBeDisabled();
 await review.getByRole("textbox",{name:"Confirm cleanup resource name"}).fill("PRUNE");
 await review.getByRole("button",{name:"Run system prune",exact:true}).click();
 await expect(cleanup.getByRole("region",{name:"Cleanup result",exact:true})).toContainText("Docker reported reclaimed space");
 await page.evaluate(()=>(window as any).__blockedPrune=true);
 await all.check();
 await cleanup.getByRole("button",{name:"Review system prune",exact:true}).click();
 await expect(review).toContainText("--all");
 await expect(review).toContainText("Protected workload");
 await review.getByRole("textbox",{name:"Confirm cleanup resource name"}).fill("PRUNE");
 await expect(review.getByRole("button",{name:"Run system prune",exact:true})).toBeDisabled();
});

test("canceling cleanup preserves completed results and skips remaining selections",async({page})=>{
 await page.evaluate(()=>{(window as any).__twoCleanup=true;(window as any).__holdCleanup=true;});
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
 const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
 await docker.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Cleanup",exact:true}).click();
 const cleanup=docker.getByRole("region",{name:"Docker cleanup",exact:true});
 await cleanup.getByRole("checkbox",{name:"Select dangling-fixture",exact:true}).check();
 await cleanup.getByRole("navigation",{name:"Cleanup categories"}).getByRole("button",{name:/Networks/}).click();
 await cleanup.getByRole("checkbox",{name:"Select old-network",exact:true}).check();
 await cleanup.getByRole("button",{name:"Review cleanup",exact:true}).click();
 const review=page.getByRole("dialog",{name:"Review Docker operation",exact:true});
 await review.getByRole("textbox",{name:"Confirm cleanup resource name"}).fill("DELETE 2");
 await review.getByRole("button",{name:"Remove selected",exact:true}).click();
 await docker.getByRole("button",{name:"Cancel remaining items",exact:true}).click();
 const result=cleanup.getByRole("region",{name:"Cleanup result",exact:true});
 await expect(result).toContainText("removed");
 await expect(result).toContainText("skipped");
 expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_docker_cancel").length)).toBe(1);
});

test("configuration pages preserve shells and never inspect or mutate on navigation", async ({page}, testInfo) => {
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  const before=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>/ssh_(terminal_open|stream_close|inspection_run|action_execute|connect)/.test(c.cmd)));
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await expect(setup.getByText("Not checked",{exact:true})).toHaveCount(6);
  await expect(setup.getByRole("button",{name:"Inspect server",exact:true})).toBeEnabled();
  await page.screenshot({path:testInfo.outputPath("quick-setup.png")});
  await setup.getByRole("button",{name:"View Users and SSH details",exact:true}).click();
  const details=page.getByRole("dialog",{name:"Users and SSH details",exact:true});
  await details.getByRole("button",{name:"Open SSH Access",exact:true}).click();
  await expect(details).toHaveCount(0);
  const access=page.getByRole("region",{name:"SSH Access",exact:true});
  await expect(access.getByText("SSH server policy",{exact:true})).toBeVisible();
  await expect(access.getByRole("region",{name:"SSH server policy",exact:true}).getByText("Not inspected",{exact:true})).toBeVisible();
  await expect(access.getByText("tester",{exact:true})).toBeVisible();
  await page.setViewportSize({width:700,height:800});
  await page.screenshot({path:testInfo.outputPath("ssh-access-narrow.png")});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.getByRole("button",{name:"Toggle tool sidebar",exact:true}).click();
  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>/ssh_(terminal_open|stream_close|inspection_run|action_execute|connect)/.test(c.cmd)))).toEqual(before);
});

test("shared theme text and input boundaries meet contrast targets",async({page})=>{
  const ratios=await page.evaluate(()=>{
    const color=(name:string)=>{
      const node=document.createElement("span");
      node.style.color=`var(--${name})`;
      document.body.append(node);
      const channels=getComputedStyle(node).color.match(/[\d.]+/g)!.slice(0,3).map(Number);
      node.remove();
      const linear=channels.map(v=>{const c=v/255;return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;});
      return linear[0]*0.2126+linear[1]*0.7152+linear[2]*0.0722;
    };
    const ratio=(a:string,b:string)=>{const x=color(a),y=color(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
    return {
      text:["foreground","muted-foreground","success","warning","destructive","info"].flatMap(text=>["background","card","secondary","sidebar","accent"].map(bg=>({pair:`${text}/${bg}`,value:ratio(text,bg)}))),
      primary:ratio("primary","primary-foreground"),
      boundary:ratio("input","background"),
      focus:ratio("ring","background"),
    };
  });
  for(const pair of ratios.text) expect(pair.value,pair.pair).toBeGreaterThanOrEqual(4.5);
  expect(ratios.primary).toBeGreaterThanOrEqual(4.5);
  expect(ratios.boundary).toBeGreaterThanOrEqual(3);
  expect(ratios.focus).toBeGreaterThanOrEqual(3);
});

test("Appearance previews apply themes in place and restore each choice after restart",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  const sessions=await page.evaluate(()=>(window as any).__calls.filter((c:any)=>["ssh_terminal_open","ssh_stream_close"].includes(c.cmd)));
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  const appearance=page.getByRole("region",{name:"Appearance",exact:true});
  await expect(appearance.getByRole("radio")).toHaveCount(4);
  await appearance.getByRole("radio",{name:"Tokyo Night",exact:true}).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme","tokyo-night");
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem("__fixture_settings")??"{}").theme)).toBe("tokyo-night");
  await appearance.scrollIntoViewIfNeeded();
  await appearance.screenshot({path:testInfo.outputPath("appearance-themes.png")});
  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>["ssh_terminal_open","ssh_stream_close"].includes(c.cmd)))).toEqual(sessions);
  // xterm's viewport is recolored through options without replacing its SSH session.
  await expect(page.locator(".xterm-scrollable-element").first()).toHaveCSS("background-color","rgb(22, 22, 30)");
  for(const [name,id] of [["Tokyo Night","tokyo-night"],["One Dark Pro","one-dark-pro"],["GitHub Dark","github-dark"],["Forest Mint","forest-mint"]]){
    await page.getByRole("button",{name:"Settings",exact:true}).click();
    await appearance.getByRole("radio",{name,exact:true}).check();
    await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem("__fixture_settings")??"{}").theme)).toBe(id);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme",id);
    await page.getByRole("button",{name:"Settings",exact:true}).click();
    await expect(appearance.getByRole("radio",{name,exact:true})).toBeChecked();
    await nav.getByRole("button",{name:"Overview",exact:true}).click();
  }
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await appearance.getByRole("radio",{name:"Forest Mint",exact:true}).focus();
  await page.keyboard.press("ArrowRight");
  await expect(appearance.getByRole("radio",{name:"Tokyo Night",exact:true})).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme","tokyo-night");
});

test("failed theme saves are visible and retain the last saved selection after restart",async({page})=>{
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("radio",{name:"GitHub Dark",exact:true}).check();
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem("__fixture_settings")??"{}").theme)).toBe("github-dark");
  await page.evaluate(()=>{(window as any).__databaseSaveFailure=true;});
  await page.getByRole("radio",{name:"One Dark Pro",exact:true}).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme","one-dark-pro");
  await expect(page.getByRole("alert")).toContainText("Settings could not be saved");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme","github-dark");
});

test("theme changes recolor the remote editor and retain unsaved drafts",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Files",exact:true}).click();
  const files=page.getByRole("region",{name:"Fixture Alpha files"});
  await files.getByRole("button",{name:"Edit folder path"}).click();
  await files.getByRole("textbox",{name:"Remote folder path"}).fill("/home/tester");
  await files.getByRole("button",{name:"Go",exact:true}).click();
  await files.getByRole("button",{name:"app.yaml",exact:true}).click();
  const editor=files.getByRole("textbox",{name:"Remote file editor",exact:true});
  await editor.fill("port: 4567");
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("radio",{name:"GitHub Dark",exact:true}).check();
  await nav.getByRole("button",{name:"Files",exact:true}).click();
  await expect(editor).toContainText("port: 4567");
  await expect(files.locator(".cm-editor")).toHaveCSS("background-color","rgb(13, 17, 23)");
  await expect(files).toContainText("Unsaved changes");
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_file_read").length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_file_commit").length)).toBe(0);
});

test("Tokyo Night and One Dark Pro use original workbench fills without changing GitHub Dark",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  for(const [name,id,foreground,button] of [
    ["Tokyo Night","tokyo-night","rgb(169, 177, 214)","rgba(61, 89, 161, 0.867)"],
    ["One Dark Pro","one-dark-pro","rgb(171, 178, 191)","rgb(64, 71, 84)"],
    ["GitHub Dark","github-dark","rgb(230, 237, 243)","rgb(121, 192, 255)"],
  ]){
    await page.getByRole("button",{name:"Settings",exact:true}).click();
    await page.getByRole("radio",{name,exact:true}).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme",id);
    await page.getByRole("region",{name:"Appearance",exact:true}).screenshot({path:testInfo.outputPath(`${id}-picker.png`)});
    await nav.getByRole("button",{name:"Overview",exact:true}).click();
    await expect(page.locator("body")).toHaveCSS("color",foreground);
    await expect(page.getByRole("button",{name:"Inspect",exact:true})).toHaveCSS("background-color",button);
    await page.screenshot({path:testInfo.outputPath(`${id}-workspace.png`)});
  }
});

test("configuration inspection is explicit, shared across tools and retained across Home",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_configuration_snapshot"))).toHaveLength(0);
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByText("Incomplete",{exact:true})).toHaveCount(2);
  await expect(setup.getByText("Needs attention",{exact:true})).toHaveCount(1);
  await setup.getByRole("checkbox",{name:"Select Essential software",exact:true}).check();
  await setup.getByRole("checkbox",{name:"Select Users and SSH",exact:true}).check();
  await setup.getByRole("button",{name:"Review selection",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review setup selection",exact:true});
  await expect(review).toContainText("Fixture Alpha");
  await expect(review).toContainText("Execution is unavailable");
  await review.getByRole("button",{name:"Close review",exact:true}).click();
  await page.screenshot({path:testInfo.outputPath("quick-setup-inspected.png")});
  await setup.getByRole("button",{name:"View Users and SSH details",exact:true}).click();
  const details=page.getByRole("dialog",{name:"Users and SSH details",exact:true});
  await details.getByRole("button",{name:"Open SSH Access",exact:true}).click();
  await expect(details).toHaveCount(0);
  const ssh=page.getByRole("region",{name:"SSH Access",exact:true});
  await expect(ssh).toContainText("Not independently verified");
  await expect(ssh).toContainText("Default invocation only");
  await nav.getByRole("button",{name:"UFW Firewall",exact:true}).click();
  const firewall=page.getByRole("region",{name:"Fixture Alpha UFW Firewall inspection",exact:true});
  await expect(firewall.getByRole("table").getByRole("row")).toHaveCount(2);
  await expect(firewall).toContainText("22/tcp");
  await expect(firewall.getByRole("status")).toContainText("Active");
  await page.screenshot({path:testInfo.outputPath("firewall-inspected.png")});
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  await page.getByRole("article",{name:"Fixture Alpha server"}).getByRole("button",{name:"Open workspace",exact:true}).click();
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await expect(setup.getByRole("checkbox",{name:"Select Essential software",exact:true})).toBeChecked();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);
  await setup.getByRole("button",{name:"Refresh configuration",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_configuration_snapshot").length)).toBe(2);
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("fixture-host");
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_action_execute"))).toHaveLength(0);
});

test("configuration failures do not retry and connection changes mark cached evidence stale",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await page.evaluate(()=>{(window as any).__configurationFailure=true;});
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("alert")).toContainText("Fixture configuration unavailable");
  await page.clock.fastForward(10000);
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);
  await page.evaluate(()=>{(window as any).__configurationFailure=false;});
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  await page.evaluate(()=>{(window as any).__connectionGeneration=2;});
  await page.clock.fastForward(2100);
  await expect(setup).toContainText("Previous connection; stale evidence");
  await expect(setup.getByRole("checkbox",{name:"Select System",exact:true})).toBeDisabled();
  await setup.getByRole("button",{name:"Refresh configuration",exact:true}).click();
  await expect(setup).not.toContainText("Previous connection; stale evidence");
  await page.evaluate(()=>{(window as any).__configurationDisconnected=true;});
  await page.clock.fastForward(2100);
  await expect(setup).toContainText("Server disconnected");
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeDisabled();
});

test("Quick Setup details separate package caches, local users and public-key metadata",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await page.setViewportSize({width:1366,height:900});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  await page.screenshot({path:testInfo.outputPath("quick-setup-checklist.png")});
  const openDetails=async(name:string)=>{
    await setup.getByRole("button",{name:`View ${name} details`,exact:true}).click();
    const drawer=page.getByRole("dialog",{name:`${name} details`,exact:true});
    await expect(drawer).toBeVisible();
    return drawer;
  };
  await expect(setup.getByRole("button",{name:"Review selection",exact:true})).toHaveCount(0);
  await expect(setup.getByRole("button",{name:"Clear selection",exact:true})).toHaveCount(0);
  await setup.getByRole("checkbox",{name:"Select System",exact:true}).check();
  await expect(setup.getByText("1 selected",{exact:true})).toBeVisible();
  await setup.getByRole("button",{name:"Clear selection",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Review selection",exact:true})).toHaveCount(0);
  await expect(setup.getByRole("checkbox",{name:"Select System",exact:true})).not.toBeChecked();
  const system=await openDetails("System");
  await expect(system).toContainText("5 updates (cached; not a current update check)");
  await expect(system).toContainText("fixture-host");
  await expect(system).toContainText("Runtime provenance");
  await expect(system).toContainText("Unknown");
  await page.screenshot({path:testInfo.outputPath("quick-setup-details-desktop.png")});
  await page.keyboard.press("Escape");
  await expect(system).toHaveCount(0);
  await expect(setup.getByRole("button",{name:"View System details",exact:true})).toBeFocused();
  const essentials=await openDetails("Essential software");
  await expect(essentials).toContainText("git 2.39.5 (installed)");
  await expect(essentials).toContainText("Git package and ownership");
  await expect(essentials).toContainText("Executable presence does not establish package ownership");
  await expect(essentials).toContainText("Running status");
  await expect(essentials.getByRole("region",{name:"Other details",exact:true})).toContainText("Installation does not prove a process is running or in use");
  await essentials.getByRole("button",{name:"Close details",exact:true}).click();
  const security=await openDetails("Security");
  await expect(security).toContainText("fail2ban.service ActiveState");
  await expect(security).toContainText("apt-daily-upgrade.timer ActiveState");
  await expect(security).toContainText("Fail2ban jail count");
  await expect(security).toContainText("Installation alone does not establish protection.");
  await security.getByRole("button",{name:"Close details",exact:true}).click();
  const sshDetails=await openDetails("Users and SSH");
  await expect(sshDetails).toContainText("Default invocation only; runtime flags may differ.");
  await expect(sshDetails).toContainText("ssh.socket ActiveState");
  await expect(sshDetails).toContainText("UID 1000");
  await expect(sshDetails).toContainText("SHA256:fixturePublicFingerprint");
  await expect(sshDetails.getByRole("region",{name:"Local users",exact:true})).toContainText("does not prove administrative privileges");
  await expect(sshDetails.getByRole("region",{name:"Authorized public keys",exact:true})).toContainText("not working login methods");
  await expect(sshDetails.getByRole("region",{name:"Authorized public keys",exact:true})).not.toContainText("UID 1000");
  await expect(sshDetails.getByRole("region",{name:"Local users",exact:true})).not.toContainText("SHA256:fixturePublicFingerprint");
  await expect(sshDetails.getByRole("region",{name:"SSH policy",exact:true})).not.toContainText("SHA256:fixturePublicFingerprint");
  await page.setViewportSize({width:640,height:800});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-details-640.png")});
  await sshDetails.getByRole("button",{name:"Open SSH Access",exact:true}).click();
  await expect(sshDetails).toHaveCount(0);
  const ssh=page.getByRole("region",{name:"SSH Access",exact:true});
  await expect(ssh.getByRole("region",{name:"SSH server policy",exact:true})).toContainText("ssh.socket ActiveState");
  const users=ssh.getByRole("region",{name:"Local users",exact:true});
  await expect(users).toContainText("UID 1000");
  await expect(users).toContainText("does not prove administrative privileges");
  const keys=ssh.getByRole("region",{name:"Authorized public keys",exact:true});
  await expect(keys).toContainText("SHA256:fixturePublicFingerprint");
  await expect(keys).toContainText("Restricted options present (values hidden)");
  await expect(keys).toContainText("not working login methods");
  await expect(keys).not.toContainText("UID 1000");
  await expect(users).not.toContainText("SHA256:fixturePublicFingerprint");
  await expect(ssh.getByRole("region",{name:"SSH server policy",exact:true})).not.toContainText("SHA256:fixturePublicFingerprint");
  await page.screenshot({path:testInfo.outputPath("ssh-users-and-keys.png")});
  await page.setViewportSize({width:640,height:800});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("ssh-users-and-keys-narrow.png")});
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("fixturePublicFingerprint");
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_action_execute"))).toHaveLength(0);
});

test("canceling a first configuration inspection keeps no evidence and permits an explicit retry",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await page.evaluate(()=>{(window as any).__holdConfiguration=true;});
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Cancel inspection",exact:true})).toBeVisible();

  const keys=await page.evaluate(()=>(window as any).__configurationHeld.keys() as string[]);
  expect(keys).toHaveLength(1);
  const [operationId,profileId,connectionId]=keys[0]!.split("|");
  expect(profileId).toBe(first);
  expect(connectionId).toBe(`connection-${first}-1`);
  expect(operationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  const snapshots=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"));
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]).toMatchObject({profileId:first,connectionId,operationId});

  // A failed native cancellation is visible and leaves the same inspection pending.
  await page.evaluate(()=>{(window as any).__configurationCancelFailure=true;});
  await setup.getByRole("button",{name:"Cancel inspection",exact:true}).click();
  await expect(setup.getByRole("alert")).toContainText("Fixture cancellation unavailable");
  await expect(setup.getByText(/Inspection canceled\./)).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__configurationHeld.keys())).toEqual(keys);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);

  // A successful cancellation is acknowledged while the snapshot settles.
  await page.evaluate(()=>{(window as any).__configurationCancelFailure=false;(window as any).__holdConfigurationCancel=true;});
  await setup.getByRole("button",{name:"Cancel inspection",exact:true}).click();
  const canceling=setup.getByRole("button",{name:"Canceling…",exact:true});
  await expect(canceling).toBeDisabled();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_cancel"))).toHaveLength(2);
  await page.evaluate(args=>(window as any).__configurationHeld.releaseCancel(args.profileId,args.connectionId,args.operationId),{profileId,connectionId,operationId});
  await expect(setup.getByText(/Inspection canceled\. No snapshot was collected\./)).toBeVisible();
  await expect(setup.getByRole("alert")).toHaveCount(0);
  await expect(setup.getByText("Not checked",{exact:true})).toHaveCount(6);
  await expect(setup.getByRole("button",{name:"Inspect server",exact:true})).toBeEnabled();

  // Retrying is explicit, allocates a new operation and delivers evidence.
  await page.evaluate(()=>{(window as any).__holdConfigurationCancel=false;});
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Cancel inspection",exact:true})).toBeVisible();
  const retryKeys=await page.evaluate(()=>(window as any).__configurationHeld.keys() as string[]);
  expect(retryKeys).toHaveLength(1);
  const [retryOperationId,retryProfileId,retryConnectionId]=retryKeys[0]!.split("|");
  expect(retryOperationId).not.toBe(operationId);
  expect(retryProfileId).toBe(first);
  expect(retryConnectionId).toBe(connectionId);
  await page.evaluate(args=>(window as any).__configurationHeld.release(args.profileId,args.connectionId,args.operationId),{profileId:retryProfileId!,connectionId:retryConnectionId!,operationId:retryOperationId!});
  await expect(setup.getByText("Incomplete",{exact:true})).toHaveCount(2);
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(2);

  // Activity records cancellation without echoing evidence values.
  await page.getByRole("button",{name:"Show command console",exact:true}).click();
  const consolePanel=page.getByRole("region",{name:"Fixture Alpha command console"});
  await expect(consolePanel).toContainText(/cancell?ed/i);
  await expect(consolePanel).not.toContainText("fixturePublicFingerprint");
  await expect(consolePanel).not.toContainText("fixture-host");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_action_execute"))).toHaveLength(0);
});

test("cancel before configuration collection starts never submits a snapshot",async({page})=>{
  await page.evaluate(()=>{(window as any).__holdConfigurationDescribe=true;});
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>typeof (window as any).__releaseConfigurationDescribe)).toBe("function");
  await setup.getByRole("button",{name:"Cancel inspection",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Canceling…",exact:true})).toBeDisabled();
  await page.evaluate(()=>(window as any).__releaseConfigurationDescribe());
  await expect(setup.getByRole("status")).toHaveText("Inspection canceled. No snapshot was collected.");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_cancel"))).toHaveLength(1);
  await expect(setup.getByRole("button",{name:"Inspect server",exact:true})).toBeEnabled();
});

test("successful late configuration response is discarded after cancel",async({page})=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  const before=await setup.getByText(/^Observed /).textContent();
  await page.clock.fastForward(2000);
  await page.evaluate(()=>{(window as any).__holdConfiguration=true;(window as any).__configurationLateSuccess=true;});
  await setup.getByRole("button",{name:"Refresh configuration",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__configurationHeld.keys().length)).toBe(1);
  await setup.getByRole("button",{name:"Cancel inspection",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Canceling…",exact:true})).toBeDisabled();
  await page.evaluate(()=>{
    const [op,profile,connection]=(window as any).__configurationHeld.keys()[0].split("|");
    (window as any).__configurationHeld.release(profile,connection,op);
  });
  await expect(setup.getByRole("status")).toHaveText("Inspection canceled. Previous evidence was retained.");
  await expect(setup.getByText(/^Observed /)).toHaveText(before!);
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
});

test("canceling a configuration refresh retains prior evidence and leaves open sessions untouched",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByText("Incomplete",{exact:true})).toHaveCount(2);
  const observedBefore=await setup.getByText(/^Observed /).textContent();
  expect(observedBefore).toContain("Snapshot, not live polling");

  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  const streamsBefore=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_stream_close"));
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);

  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await page.evaluate(()=>{(window as any).__holdConfiguration=true;});
  await setup.getByRole("button",{name:"Refresh configuration",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Cancel inspection",exact:true})).toBeVisible();
  const keys=await page.evaluate(()=>(window as any).__configurationHeld.keys() as string[]);
  expect(keys).toHaveLength(1);
  const [operationId,profileId,connectionId]=keys[0]!.split("|");
  expect(profileId).toBe(first);
  const refreshes=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"));
  expect(refreshes).toHaveLength(2);
  expect(refreshes[1]).toMatchObject({profileId:first,connectionId,operationId});

  // Navigation keeps the pending refresh bound to the original snapshot request.
  await setup.getByRole("button",{name:"View Users and SSH details",exact:true}).click();
  const details=page.getByRole("dialog",{name:"Users and SSH details",exact:true});
  await details.getByRole("button",{name:"Open SSH Access",exact:true}).click();
  await expect(details).toHaveCount(0);
  const ssh=page.getByRole("region",{name:"SSH Access",exact:true});
  await expect(ssh.getByRole("button",{name:"Cancel inspection",exact:true})).toBeVisible();
  await expect(ssh).toContainText("SHA256:fixturePublicFingerprint");
  await expect(ssh.getByText(/^Observed /)).toHaveText(observedBefore!);
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Cancel inspection",exact:true})).toBeVisible();
  await expect(setup.getByText(/^Observed /)).toHaveText(observedBefore!);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(2);

  // Canceling keeps the previous timestamp and values, and says so.
  await page.evaluate(()=>{(window as any).__holdConfigurationCancel=true;});
  await setup.getByRole("button",{name:"Cancel inspection",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Canceling…",exact:true})).toBeDisabled();
  await page.evaluate(args=>(window as any).__configurationHeld.releaseCancel(args.profileId,args.connectionId,args.operationId),{profileId,connectionId,operationId});
  await expect(setup.getByText(/Inspection canceled\. Previous evidence was retained\./)).toBeVisible();
  await expect(setup.getByText(/^Observed /)).toHaveText(observedBefore!);
  await expect(setup.getByText("Incomplete",{exact:true})).toHaveCount(2);
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  await page.evaluate(()=>{(window as any).__holdConfigurationCancel=false;(window as any).__holdConfiguration=false;});

  // One cancel for the same operation; no probes, mutations or unrelated stream closes.
  const cancels=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_cancel"));
  expect(cancels).toHaveLength(1);
  expect(cancels[0]).toMatchObject({profileId:first,connectionId,operationId});
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(2);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_inspection_run","ssh_action_execute","ssh_connect","ssh_disconnect"].includes(call.cmd)))).toHaveLength(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_stream_close"))).toHaveLength(streamsBefore.length);
  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await page.clock.fastForward(10500);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(2);
});

test("native readiness review blocks every category and rechecks cached evidence without SSH",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  await setup.getByRole("checkbox",{name:"Select Essential software",exact:true}).check();
  await setup.getByRole("checkbox",{name:"Select Users and SSH",exact:true}).check();
  await setup.getByRole("button",{name:"Review selection",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Review setup selection",exact:true});
  await expect(dialog).toContainText("Preview only");
  await expect(dialog).toContainText("Execution is unavailable");
  await expect(dialog).toContainText("Users and SSH");
  await expect(dialog).toContainText("Essential software");
  await expect(dialog).toContainText("Partial evidence");
  await expect(dialog).toContainText("Evidence ready");
  await expect(dialog).toContainText("validated backups, approvals and independent recovery");
  await expect(dialog).toContainText("incomplete; verify the remaining items directly on the server");
  await expect(dialog.locator("li").filter({hasText:"Execution unavailable: validated backups, approvals and independent recovery are not implemented for this workflow."})).toHaveCount(1);
  await expect(dialog.getByRole("button",{name:"Apply",exact:true})).toHaveCount(0);
  await dialog.getByRole("button",{name:"Recheck review",exact:true}).click();
  await expect(dialog.getByRole("status")).toContainText("Review still matches the current connection and snapshot.");
  await expect(dialog.getByRole("status")).toContainText("cached evidence, not a fresh remote inspection");
  const reviews=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_review"));
  const validations=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_review_validate"));
  expect(reviews).toHaveLength(1);
  expect(reviews[0]).toMatchObject({profileId:first,connectionId:`connection-${first}-1`,selected:["essentials","ssh"]});
  expect(reviews[0].snapshotId).toMatch(/^[0-9a-f-]{36}$/);
  expect(validations).toHaveLength(1);
  expect(validations[0].reviewId).toMatch(/^[0-9a-f-]{36}$/);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_inspection_run","ssh_action_execute","ssh_connect","ssh_disconnect"].includes(call.cmd)))).toHaveLength(0);
  await page.screenshot({path:testInfo.outputPath("native-review-wide.png")});
  await page.setViewportSize({width:800,height:600});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("native-review-narrow.png")});
});

test("native review errors require explicit retry and never retry automatically",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  await setup.getByRole("checkbox",{name:"Select System",exact:true}).check();
  await page.evaluate(()=>{(window as any).__configurationReviewFailure=true;});
  await setup.getByRole("button",{name:"Review selection",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Review setup selection",exact:true});
  await expect(dialog.getByRole("alert")).toContainText("Fixture configuration review unavailable");
  await expect(dialog.getByRole("button",{name:"Retry review",exact:true})).toBeEnabled();
  await page.clock.fastForward(10000);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_review"))).toHaveLength(1);
  await page.evaluate(()=>{(window as any).__configurationReviewFailure=false;});
  await dialog.getByRole("button",{name:"Retry review",exact:true}).click();
  await expect(dialog).toContainText("Execution is unavailable");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  const reviews=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_review"));
  expect(reviews).toHaveLength(2);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_action_execute"))).toHaveLength(0);
});

test("closing a pending native review ignores late data and context changes invalidate it",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  await setup.getByRole("checkbox",{name:"Select System",exact:true}).check();
  await page.evaluate(()=>{(window as any).__holdConfigurationReview=true;});
  await setup.getByRole("button",{name:"Review selection",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Review setup selection",exact:true});
  await expect(dialog.getByRole("status")).toContainText("Creating review…");
  await dialog.getByRole("button",{name:"Close review",exact:true}).click();
  await expect(page.getByRole("dialog",{name:"Review setup selection",exact:true})).toHaveCount(0);
  await page.evaluate(()=>Boolean((window as any).__configurationHeld.releaseReview("11111111-1111-4111-8111-111111111111")));
  await page.clock.fastForward(1000);
  await expect(page.getByRole("dialog",{name:"Review setup selection",exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);

  // A new selection must create a review for only the newly selected category.
  await page.evaluate(()=>{(window as any).__holdConfigurationReview=false;});
  await setup.getByRole("checkbox",{name:"Select System",exact:true}).uncheck();
  await setup.getByRole("checkbox",{name:"Select Docker",exact:true}).check();
  await setup.getByRole("button",{name:"Review selection",exact:true}).click();
  await expect(dialog).toContainText("Docker");
  const reviews=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_review"));
  expect(reviews).toHaveLength(2);
  expect(reviews[1].selected).toEqual(["docker"]);

  // A reconnected generation invalidates and closes the displayed review.
  await page.evaluate(()=>{(window as any).__connectionGeneration=2;});
  await page.clock.fastForward(2100);
  await expect(page.getByRole("dialog",{name:"Review setup selection",exact:true})).toHaveCount(0);
  await expect(setup).toContainText("Previous connection; stale evidence");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_inspection_run","ssh_action_execute","ssh_connect","ssh_disconnect"].includes(call.cmd)))).toHaveLength(0);
});

test("expired native review recheck fails explicitly and retry creates a new review without SSH",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  await setup.getByRole("checkbox",{name:"Select System",exact:true}).check();
  await setup.getByRole("button",{name:"Review selection",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Review setup selection",exact:true});
  await expect(dialog).toContainText("Execution is unavailable");
  await page.clock.fastForward(120001);
  await dialog.getByRole("button",{name:"Recheck review",exact:true}).click();
  await expect(dialog.getByRole("alert")).toContainText("expired");
  await expect(dialog.getByRole("alert")).toContainText("Create a new review");
  await expect(dialog).not.toContainText("Execution is unavailable");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_review_validate"))).toHaveLength(1);
  // Explicit retry creates a new review from the cached source; it never extends the old one.
  await dialog.getByRole("button",{name:"Retry review",exact:true}).click();
  await expect(dialog).toContainText("Execution is unavailable");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_review"))).toHaveLength(2);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_review_validate"))).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_action_execute"))).toHaveLength(0);
});

test("native review keeps all six categories readable and keyboard reachable at narrow widths",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Open server inspection",exact:true}).click();
  await setup.getByRole("button",{name:"Inspect server",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Refresh configuration",exact:true})).toBeEnabled();
  for(const name of ["System","Users and SSH","Security","Essential software","Docker","Resources"])
    await setup.getByRole("checkbox",{name:`Select ${name}`,exact:true}).check();
  await setup.getByRole("button",{name:"Review selection",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Review setup selection",exact:true});
  for(const name of ["System","Users and SSH","Security","Essential software","Docker","Resources"])
    await expect(dialog).toContainText(name);
  await page.screenshot({path:testInfo.outputPath("native-review-six-categories.png")});
  await page.setViewportSize({width:800,height:600});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  await dialog.getByRole("button",{name:"Recheck review",exact:true}).focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("status")).toContainText("Review still matches the current connection and snapshot.");
  await page.screenshot({path:testInfo.outputPath("native-review-six-categories-narrow.png")});
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_configuration_snapshot"))).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_action_execute"))).toHaveLength(0);
});

test("Quick Setup wizard saves a per-server draft, blocks invalid forward steps and never contacts SSH",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  const saves=()=>page.evaluate(k=>(window as any).__calls.filter((call:any)=>call.cmd==="app_save_document"&&call.key===k).length,draftKey);
  const remoteCalls=()=>page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_configuration_snapshot","ssh_connect","ssh_inspection_run","ssh_action_execute"].includes(call.cmd)));
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(setup.getByRole("complementary",{name:"Setup preview"})).toContainText("Administrator access uses a separate review.");
  await expect(setup.getByRole("button",{name:"Step 1: Connection overview",exact:true})).toHaveAttribute("aria-current","step");
  expect(await saves()).toBe(0);
  expect(await remoteCalls()).toHaveLength(0);

  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true})).toHaveAttribute("aria-current","step");
  await setup.getByLabel("Administrator username").fill("-bad");
  await expect(setup.getByRole("alert")).toContainText("lowercase letters");
  await expect(setup.getByRole("button",{name:"Next step",exact:true})).toBeDisabled();
  await expect(setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true})).toBeDisabled();
  await setup.getByRole("button",{name:"Back",exact:true}).click();
  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await expect(setup.getByLabel("Administrator username")).toHaveValue("deploy");
  await setup.getByLabel("Administrator username").fill("ops-user");
  await setup.getByRole("button",{name:/Use an existing administrator/}).click();
  await setup.getByRole("button",{name:"Next step",exact:true}).click();

  await setup.getByRole("button",{name:/Generate a new key/}).click();
  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await expect(setup.getByLabel("Target SSH port")).toHaveValue("52022");
  await setup.getByLabel("Target SSH port").fill("70000");
  await expect(setup.getByRole("alert")).toContainText("1 to 65535");
  await expect(setup.getByRole("button",{name:"Next step",exact:true})).toBeDisabled();
  await setup.getByRole("button",{name:"Back",exact:true}).click();
  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await expect(setup.getByLabel("Target SSH port")).toHaveValue("52022");
  await setup.getByRole("checkbox",{name:/I understand/}).check();
  await setup.getByRole("button",{name:"Next step",exact:true}).click();

  await setup.getByRole("button",{name:/^JavaScript \/ PM2/}).click();
  await expect(setup.getByRole("button",{name:"Next step",exact:true})).toBeInViewport();
  await page.mouse.move(0,0);
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
  await page.screenshot({path:testInfo.outputPath("quick-setup-stack-desktop.png")});
  await page.setViewportSize({width:800,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.setViewportSize({width:1366,height:900});
  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await setup.getByRole("button",{name:/Neovim \+ LazyVim/}).click();
  await setup.getByRole("checkbox",{name:"Herdr",exact:true}).check();
  await page.mouse.move(0,0);
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
  await page.screenshot({path:testInfo.outputPath("quick-setup-editor-desktop.png")});
  await setup.getByRole("button",{name:"Next step",exact:true}).click();

  const nodeRuntime=setup.getByRole("checkbox",{name:/NVM \+ Node\.js/});
  await expect(nodeRuntime).toBeChecked();
  await expect(nodeRuntime).toBeDisabled();
  await expect(setup).toContainText("LazyVim adds Git, ripgrep and fd once.");
  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Step 8: Review and finish",exact:true})).toHaveAttribute("aria-current","step");
  await expect(setup.getByText("Administrator access is applied and verified separately in the SSH key step. SSH port, login-policy and UFW changes remain pending.",{exact:true})).toBeVisible();
  await expect(setup.getByRole("button",{name:"Technical details",exact:true})).toBeVisible();
  await expect(setup.getByRole("complementary",{name:"Draft summary"})).toHaveCount(0);
  await expect(setup).toContainText("Herdr");
  await expect(page.getByRole("button",{name:/install/i})).toHaveCount(0);
  expect(await remoteCalls()).toHaveLength(0);
  await page.screenshot({path:testInfo.outputPath("quick-setup-review-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-review-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  await page.clock.fastForward(300);
  const stored=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),draftKey);
  expect(stored).toMatchObject({version:1,step:8,administrator:{mode:"existing",username:"ops-user"},access:{port:52022,recoveryAcknowledged:true},stack:{choice:"javascript"}});
  expect(stored.runtimes).toContain("nvm-node");
  expect(stored.tools.editor).toBe("lazyvim");
  expect(stored.tools.utilities).toContain("herdr");
  expect(JSON.stringify(stored)).not.toMatch(/password|verified|approval/i);

  await page.reload();
  const reloaded=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(reloaded.getByRole("button",{name:"Step 8: Review and finish",exact:true})).toHaveAttribute("aria-current","step");
  await expect(reloaded).toContainText("ops-user");
  expect(await remoteCalls()).toHaveLength(0);

  await page.getByRole("tab",{name:/Fixture Beta/}).click();
  await page.getByRole("navigation",{name:"Fixture Beta tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const beta=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(beta.getByRole("button",{name:"Step 1: Connection overview",exact:true})).toHaveAttribute("aria-current","step");
  await expect(beta).not.toContainText("ops-user");
  expect(await page.evaluate(k=>JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k],`vps-pilot:quick-setup-draft:v1:${second}`)).toBeUndefined();

  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const compactStep=beta.getByRole("button",{name:/Current step 1: Connect and inspect/});
  await expect(compactStep).toBeVisible();
  await compactStep.focus();
  await page.keyboard.press("Enter");
  const mobileStep2=beta.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true});
  await expect(mobileStep2).toBeVisible();
  await mobileStep2.focus();
  await page.keyboard.press("Enter");
  const switchedStep=beta.getByRole("button",{name:/Current step 2: Administrator/});
  await expect(switchedStep).toBeVisible();
  await expect(switchedStep).toBeFocused();
  await expect(beta.getByRole("button",{name:"Next step",exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath("quick-setup-wizard.png")});

  // Both server forms stay mounted; labels must target their own inputs.
  await page.setViewportSize({width:1366,height:900});
  await page.getByRole("tab",{name:/Fixture Alpha/}).click();
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await expect(setup.getByLabel("Administrator username")).toHaveValue("ops-user");
  await page.getByRole("tab",{name:/Fixture Beta/}).click();
  await beta.getByText("Administrator username",{exact:true}).click();
  await expect(beta.getByLabel("Administrator username")).toBeFocused();
  await beta.getByLabel("Administrator username").fill("beta-admin");
  await page.clock.fastForward(300);
  await page.getByRole("tab",{name:/Fixture Alpha/}).click();
  await expect(setup.getByLabel("Administrator username")).toHaveValue("ops-user");
  const betaDraft=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),`vps-pilot:quick-setup-draft:v1:${second}`);
  expect(betaDraft.administrator.username).toBe("beta-admin");
  expect(await remoteCalls()).toHaveLength(0);
});

test("Quick Setup reports a failed draft write, keeps choices and retries the latest draft",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  const stored=()=>page.evaluate(k=>{
    const docs=JSON.parse(localStorage.getItem("__fixture_documents")??"{}");
    const raw=docs[k];
    return typeof raw==="string"?JSON.parse(raw):null;
  },draftKey);
  const saves=()=>page.evaluate(k=>(window as any).__calls.filter((call:any)=>call.cmd==="app_save_document"&&call.key===k).length,draftKey);
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  const status=setup.getByRole("status",{name:"Draft save status"});
  await expect(status).toContainText("Saved");
  await page.evaluate(()=>{(window as any).__documentSaveFailures=1;});
  await setup.getByLabel("Administrator username").fill("retry-user");
  await expect(status).toContainText("Could not save");
  await expect(page.getByText("Workspace changes could not be saved to this device.",{exact:true})).toBeVisible();
  await expect(status.getByRole("button",{name:"Retry",exact:true})).toBeVisible();
  await expect(setup.getByLabel("Administrator username")).toHaveValue("retry-user");
  // The step change above was acknowledged; the failed username write must not
  // overwrite that stored draft.
  expect((await stored()).administrator.username).toBe("deploy");
  await page.mouse.move(0,0);
  await page.screenshot({path:testInfo.outputPath("quick-setup-draft-error-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-draft-error-narrow.png")});
  await page.setViewportSize({width:1366,height:900});
  await status.getByRole("button",{name:"Retry",exact:true}).click();
  await expect(status).toContainText("Saved");
  await expect.poll(stored).toMatchObject({step:2,administrator:{username:"retry-user"}});
  await expect(page.getByText("Workspace changes could not be saved to this device.",{exact:true})).toHaveCount(0);
  expect(await saves()).toBeGreaterThanOrEqual(2);
});

test("Quick Setup held draft acknowledgements never show Saved early and the newest draft wins",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await page.evaluate(()=>{(window as any).__holdDocumentSave=true;});
  const username=setup.getByLabel("Administrator username");
  await username.fill("rapid-one");
  await expect.poll(()=>page.evaluate(()=>(window as any).__documentSaves.held())).toBeGreaterThan(0);
  await username.fill("rapid-two");
  const status=setup.getByRole("status",{name:"Draft save status"});
  await expect(status).toContainText("Saving…");
  await expect(status).not.toContainText("Saved");
  await page.evaluate(()=>(window as any).__documentSaves.release());
  await expect(status).toContainText("Saving…");
  await expect(status).not.toContainText("Saved");
  await page.evaluate(()=>{(window as any).__holdDocumentSave=false;(window as any).__documentSaves.releaseAll();});
  await expect(status).toContainText("Saved");
  const stored=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),draftKey);
  expect(stored.administrator.username).toBe("rapid-two");
});

test("Quick Setup draft save state is isolated per VPS and hydrated saved state survives reload",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const alphaKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  const alphaSaves=()=>page.evaluate(k=>(window as any).__calls.filter((call:any)=>call.cmd==="app_save_document"&&call.key===k).length,alphaKey);
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const alpha=page.getByRole("region",{name:"Quick Setup",exact:true});
  await alpha.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await alpha.getByLabel("Administrator username").fill("alpha-user");
  await expect(alpha.getByRole("status",{name:"Draft save status"})).toContainText("Saved");

  await page.getByRole("tab",{name:/Fixture Beta/}).click();
  await page.getByRole("navigation",{name:"Fixture Beta tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const beta=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(beta.getByRole("status",{name:"Draft save status"})).toHaveCount(0);
  await beta.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await beta.getByLabel("Administrator username").fill("beta-user");
  await expect(beta.getByRole("status",{name:"Draft save status"})).toContainText("Saved");

  await page.getByRole("tab",{name:/Fixture Alpha/}).click();
  await expect(alpha.getByLabel("Administrator username")).toHaveValue("alpha-user");
  await expect(alpha.getByRole("status",{name:"Draft save status"})).toContainText("Saved");
  await page.reload();
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const reloaded=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(reloaded.getByRole("status",{name:"Draft save status"})).toContainText("Saved");
  // Hydration restores Saved without issuing another write.
  expect(await alphaSaves()).toBe(0);
  await page.clock.fastForward(300);
  expect(await alphaSaves()).toBe(0);
  const betaDraft=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),`vps-pilot:quick-setup-draft:v1:${second}`);
  expect(betaDraft.administrator.username).toBe("beta-user");
});

test("invalid saved Quick Setup drafts warn, are not imported or overwritten, and reset explicitly",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  const writeDraft=(raw:string)=>page.evaluate(({key,raw})=>{
    const docs=JSON.parse(localStorage.getItem("__fixture_documents")??"{}");
    docs[key]=raw;
    localStorage.setItem("__fixture_documents",JSON.stringify(docs));
  },{key:draftKey,raw});
  const stored=()=>page.evaluate(k=>JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k],draftKey);
  const saves=()=>page.evaluate(k=>(window as any).__calls.filter((call:any)=>call.cmd==="app_save_document"&&call.key===k).length,draftKey);

  await writeDraft("{not-json");
  await page.reload();
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(setup.getByRole("complementary",{name:"Saved draft cannot be used"})).toBeVisible();
  await expect(setup.getByRole("button",{name:"Reset draft",exact:true})).toBeVisible();
  expect(await saves()).toBe(0);
  expect(await stored()).toBe("{not-json");
  await page.screenshot({path:testInfo.outputPath("quick-setup-invalid-draft.png")});

  await setup.getByRole("button",{name:"Reset draft",exact:true}).click();
  await page.clock.fastForward(300);
  await expect(setup.getByRole("complementary",{name:"Saved draft cannot be used"})).toHaveCount(0);
  await expect(setup.getByRole("button",{name:"Step 1: Connection overview",exact:true})).toHaveAttribute("aria-current","step");
  const reset=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),draftKey);
  expect(reset).toMatchObject({version:1,step:1,access:{port:52022}});

  await writeDraft(JSON.stringify({version:1,padding:"x".repeat(5000)}));
  await page.reload();
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const oversized=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(oversized.getByRole("complementary",{name:"Saved draft cannot be used"})).toBeVisible();
  expect(await saves()).toBe(0);
  expect((await stored()) as string).toContain("\"padding\"");
});

test("legacy localStorage Quick Setup drafts hydrate as invalid without import or overwrite",async({page})=>{
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  const variants=[
    "",
    "{not-json",
    "x".repeat(5000),
    JSON.stringify({version:2,step:1}),
  ];
  for(const raw of variants){
    await page.evaluate(({key,raw})=>{
      const docs=JSON.parse(localStorage.getItem("__fixture_documents")??"{}");
      delete docs[key];
      localStorage.setItem("__fixture_documents",JSON.stringify(docs));
      localStorage.setItem(key,raw);
    },{key:draftKey,raw});
    await page.reload();
    await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
    const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
    await expect(setup.getByRole("complementary",{name:"Saved draft cannot be used"})).toBeVisible();
    expect(await page.evaluate(k=>localStorage.getItem(k),draftKey)).toBe(raw);
    expect(await page.evaluate(k=>Object.hasOwn(JSON.parse(localStorage.getItem("__fixture_documents")??"{}"),k),draftKey)).toBe(false);
    expect(await page.evaluate(k=>(window as any).__calls.filter((call:any)=>call.cmd==="app_save_document"&&call.key===k).length,draftKey)).toBe(0);
  }
});

test("Quick Setup creates and selects a local encrypted key without SSH actions",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  const passphrase="fixture passphrase only";
  const remoteCalls=()=>page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_configuration_snapshot","ssh_connect","ssh_inspection_run","ssh_action_execute","ssh_terminal_open"].includes(call.cmd)));
  const openStep3=async()=>{
    await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
    const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
    await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
    await expect(setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true})).toHaveAttribute("aria-current","step");
    return setup;
  };
  const setup=await openStep3();
  expect((await remoteCalls())).toHaveLength(0);
  await setup.getByRole("button",{name:/Generate a new key/}).click();
  await expect(setup.getByText("No local keys are stored in this app yet.")).toBeVisible();
  const passfield=setup.getByLabel("Passphrase (optional)",{exact:true});
  const confirm=setup.getByLabel("Confirm passphrase (optional)",{exact:true});
  await expect(passfield).toHaveAttribute("type","password");
  await expect(passfield).toHaveAttribute("autocomplete","new-password");
  await expect(confirm).toHaveAttribute("type","password");
  await passfield.fill("short");
  await expect(setup.getByRole("alert")).toContainText("at least 12 bytes");
  await expect(setup.getByRole("button",{name:"Create encrypted key",exact:true})).toBeDisabled();
  await passfield.fill(passphrase);
  await confirm.fill("mismatch phrase");
  await expect(setup.getByRole("alert")).toContainText("do not match");
  await expect(setup.getByRole("button",{name:"Create encrypted key",exact:true})).toBeDisabled();
  await confirm.fill(passphrase);
  await page.evaluate(()=>{(window as any).__holdKeyList=true;});
  await setup.getByRole("button",{name:"Create encrypted key",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>typeof (window as any).__releaseKeyList)).toBe("function");
  await expect(setup.getByText(/saved key reference is not available/)).toHaveCount(0);
  await page.evaluate(()=>{(window as any).__releaseKeyList?.();(window as any).__holdKeyList=false;});
  const selectedCard=setup.getByRole("group",{name:"Selected local key"});
  await expect(selectedCard).toBeVisible();
  await expect(selectedCard.getByText(/SHA256:fixture/)).toBeVisible();
  await expect(selectedCard.getByText(/Encrypted\s*·\s*Stored in ~\/\.ssh/)).toBeVisible();
  await expect(selectedCard.getByRole("button",{name:"Backup encrypted key",exact:true})).toBeVisible();
  await expect(setup.getByRole("status",{name:"Key activity"})).toHaveText("Encrypted key created in ~/.ssh.");
  await expect(setup.getByLabel("Passphrase (optional)",{exact:true})).toHaveCount(0);
  await expect(setup.getByRole("button",{name:"Create another key",exact:true})).toBeVisible();
  await page.mouse.move(0,0);
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
  await page.screenshot({path:testInfo.outputPath("quick-setup-keys-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.mouse.move(0,0);
  await page.screenshot({path:testInfo.outputPath("quick-setup-keys-narrow.png")});
  await page.setViewportSize({width:1366,height:900});
  await page.mouse.move(0,0);
  await setup.getByRole("button",{name:"Create another key",exact:true}).click();
  await expect(passfield).toHaveValue("");
  await expect(confirm).toHaveValue("");
  const hideCreate=setup.getByRole("button",{name:"Hide new key form",exact:true});
  await expect(hideCreate).toHaveAttribute("aria-expanded","true");
  await page.screenshot({path:testInfo.outputPath("quick-setup-keys-create-form-desktop.png")});
  await hideCreate.click();
  await expect(setup.getByRole("button",{name:"Create another key",exact:true})).toHaveAttribute("aria-expanded","false");
  await expect(passfield).toHaveCount(0);
  await page.clock.fastForward(300);
  const stored=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),draftKey);
  expect(stored.sshKey.strategy).toBe("generate");
  expect(stored.sshKey.generatedKeyId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(JSON.stringify(stored)).not.toMatch(/passphrase|password|fixture passphrase only/i);
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(passphrase);
  expect(await page.evaluate(()=>JSON.stringify((window as any).__calls))).not.toContain(passphrase);
  expect(await remoteCalls()).toHaveLength(0);

  await page.reload();
  const reloaded=await openStep3();
  const reloadedSelected=reloaded.getByRole("group",{name:"Selected local key"});
  await expect(reloadedSelected).toBeVisible();
  await expect(reloadedSelected.getByText(/SHA256:fixture/)).toBeVisible();
  const listCallsAfterReload=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="app_setup_keys_list").length);
  expect(listCallsAfterReload).toBeGreaterThan(0);
  expect(await remoteCalls()).toHaveLength(0);

  await page.evaluate(k=>{
    const docs=JSON.parse(localStorage.getItem("__fixture_documents")??"{}");
    docs[k]="{not-json";
    localStorage.setItem("__fixture_documents",JSON.stringify(docs));
  },draftKey);
  await page.reload();
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const invalid=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(invalid.getByRole("complementary",{name:"Saved draft cannot be used"})).toBeVisible();
  await invalid.getByRole("button",{name:"Reset draft",exact:true}).click();
  const afterReset=await openStep3();
  await afterReset.getByRole("button",{name:/Generate a new key/}).click();
  await afterReset.getByRole("button",{name:"Choose a stored key",exact:true}).click();
  await expect(afterReset.getByText(/SHA256:fixture/).first()).toBeVisible();
  expect(await remoteCalls()).toHaveLength(0);
  await expect(afterReset.getByRole("button",{name:"Create key without passphrase",exact:true})).toBeVisible();
  await afterReset.getByRole("button",{name:/Select key SHA256/}).first().click();
  await expect(afterReset.getByRole("group",{name:"Selected local key"})).toBeVisible();
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.mouse.move(0,0);
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
  await page.screenshot({path:testInfo.outputPath("quick-setup-keys-reset-narrow.png")});
});

test("Quick Setup copies a legacy key into the standard SSH directory only on request",async({page})=>{
  const keyId="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const legacy={keyId,fingerprint:"SHA256:legacyFixture",algorithm:"ssh-ed25519",encrypted:true,path:`/fixture/setup-keys/${keyId}`,location:"legacy"};
  await page.evaluate(key=>localStorage.setItem("__fixture_setup_keys",JSON.stringify([key])),legacy);
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await setup.getByRole("button",{name:/Generate a new key/}).click();
  const copies=()=>page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="app_setup_key_use_ssh_directory").length);
  await setup.getByRole("button",{name:"Choose a stored key",exact:true}).click();
  await setup.getByRole("button",{name:"Select key SHA256:legacyFixture",exact:true}).click();
  const selected=setup.getByRole("group",{name:"Selected local key"});
  await expect(selected).toContainText("App vault");
  expect(await copies()).toBe(0);
  await page.evaluate(()=>{(window as any).__keyCopyFailure=true;});
  await selected.getByRole("button",{name:"Put in ~/.ssh",exact:true}).click();
  await expect(setup.getByRole("alert",{name:"Key operation error"})).toContainText("Nothing was overwritten");
  await expect(selected).toContainText("App vault");
  await page.evaluate(()=>{(window as any).__keyCopyFailure=false;});
  await selected.getByRole("button",{name:"Put in ~/.ssh",exact:true}).click();
  await expect(selected).toContainText("Stored in ~/.ssh");
  await expect(selected).toContainText(legacy.fingerprint);
  await page.clock.fastForward(300);
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  expect(await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]).sshKey.generatedKeyId,draftKey)).toBe(keyId);
  expect(await copies()).toBe(2);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_connect","ssh_configuration_snapshot","ssh_action_execute"].includes(call.cmd)).length)).toBe(0);
});

test("Quick Setup key failures and backup outcomes preserve selection without leaking secrets",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  const passphrase="another fixture passphrase";
  const activity=()=>setup.getByRole("status",{name:"Key activity"});
  const operationError=()=>setup.getByRole("alert",{name:"Key operation error"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await setup.getByRole("button",{name:/Generate a new key/}).click();
  const create=setup.getByRole("button",{name:"Create encrypted key",exact:true});
  await setup.getByLabel("Passphrase (optional)",{exact:true}).fill(passphrase);
  await setup.getByLabel("Confirm passphrase (optional)",{exact:true}).fill(passphrase);
  await create.click();
  const selectedCard=setup.getByRole("group",{name:"Selected local key"});
  await expect(selectedCard).toBeVisible();
  const selectedFingerprint=await selectedCard.getByText(/SHA256:fixture/).textContent();
  await page.clock.fastForward(300);
  const selectedKeyId=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]).sshKey.generatedKeyId,draftKey);
  expect(selectedKeyId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  await page.evaluate(()=>{
    const keyId="33333333-3333-4333-8333-333333333333";
    const keys=JSON.parse(localStorage.getItem("__fixture_setup_keys")??"[]");
    if(!keys.some((key:any)=>key.keyId===keyId))keys.push({keyId,fingerprint:"SHA256:fixtureSecondStoredKey",algorithm:"ssh-ed25519",encrypted:true,path:`/fixture/.ssh/vps-pilot_${keyId}`,location:"ssh"});
    localStorage.setItem("__fixture_setup_keys",JSON.stringify(keys));
  });
  await setup.getByRole("button",{name:"Reload keys",exact:true}).click();
  const chooseStored=setup.getByRole("button",{name:"Choose a stored key",exact:true});
  await expect(chooseStored).toBeVisible();
  await chooseStored.click();
  const otherKey=setup.getByRole("button",{name:"Select key SHA256:fixtureSecondStoredKey",exact:true});
  await expect(otherKey).toBeVisible();
  await setup.getByRole("button",{name:"Create another key",exact:true}).click();

  const exportCalls=()=>page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="app_setup_key_export").length);
  const callsBeforeHold=await exportCalls();
  await page.evaluate(()=>{(window as any).__holdKeyExport=true;});
  await selectedCard.getByRole("button",{name:"Backup encrypted key",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Saving backup…",exact:true})).toBeVisible();
  await expect(setup.getByRole("button",{name:"Create key without passphrase",exact:true})).toBeDisabled();
  await expect(setup.getByRole("button",{name:"Reload keys",exact:true})).toBeDisabled();
  await expect(otherKey).toBeDisabled();
  expect(await exportCalls()).toBe(callsBeforeHold+1);
  await page.evaluate(()=>{(window as any).__releaseKeyExport?.();(window as any).__holdKeyExport=false;});
  await expect(activity()).toContainText("/fixture/backups/");

  await page.evaluate(()=>{(window as any).__keyExportCancel=true;});
  await selectedCard.getByRole("button",{name:"Backup encrypted key",exact:true}).click();
  await expect(activity()).toContainText("Backup canceled");
  await page.evaluate(()=>{(window as any).__keyExportCancel=false;(window as any).__keyExportFailure=true;});
  await selectedCard.getByRole("button",{name:"Backup encrypted key",exact:true}).click();
  await expect(operationError()).toContainText("backup failed");
  await expect(selectedCard.getByText(selectedFingerprint??"")).toBeVisible();
  await page.evaluate(()=>{(window as any).__keyExportFailure=false;});
  await selectedCard.getByRole("button",{name:"Backup encrypted key",exact:true}).click();
  await expect(activity()).toContainText("/fixture/backups/");

  await setup.getByLabel("Key filename",{exact:true}).fill("second-generation");
  await page.clock.fastForward(300);
  await page.evaluate(()=>{(window as any).__keyGenerateFailure=true;});
  await setup.getByLabel("Passphrase (optional)",{exact:true}).fill(passphrase);
  await setup.getByLabel("Confirm passphrase (optional)",{exact:true}).fill(passphrase);
  await create.click();
  await expect(operationError()).toContainText("existing key selection was preserved");
  await expect(setup.getByLabel("Passphrase (optional)",{exact:true})).toHaveValue("");
  await expect(selectedCard).toBeVisible();
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(passphrase);

  await page.evaluate(()=>{(window as any).__keyGenerateFailure=false;(window as any).__holdKeyGenerate=true;});
  await page.clock.fastForward(300);
  await setup.getByLabel("Passphrase (optional)",{exact:true}).fill(passphrase);
  await setup.getByLabel("Confirm passphrase (optional)",{exact:true}).fill(passphrase);
  await create.click();
  await expect(setup.getByRole("button",{name:"Creating key…",exact:true})).toBeVisible();
  await expect(setup.getByLabel("Passphrase (optional)",{exact:true})).toHaveValue("");
  await expect(setup.getByLabel("Confirm passphrase (optional)",{exact:true})).toHaveValue("");
  await expect(selectedCard.getByRole("button",{name:"Backup encrypted key",exact:true})).toBeDisabled();
  await expect(setup.getByRole("button",{name:"Reload keys",exact:true})).toBeDisabled();
  await setup.getByRole("button",{name:"Back",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true})).toHaveAttribute("aria-current","step");
  await page.evaluate(()=>{(window as any).__releaseKeyGenerate?.();(window as any).__holdKeyGenerate=false;});
  await page.clock.fastForward(300);
  const stored=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),draftKey);
  expect(stored.step).toBe(2);
  expect(stored.sshKey.generatedKeyId).toBe(selectedKeyId);
  expect(await setup.getByRole("alert")).toHaveCount(0);

  await page.reload();
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const afterReload=page.getByRole("region",{name:"Quick Setup",exact:true});
  await afterReload.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await afterReload.getByRole("button",{name:/Generate a new key/}).click();
  const reloadedCard=afterReload.getByRole("group",{name:"Selected local key"});
  await expect(reloadedCard).toBeVisible();
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem("__fixture_setup_keys")??"[]").length)).toBeGreaterThanOrEqual(2);
  await afterReload.getByRole("button",{name:"Create another key",exact:true}).click();

  await afterReload.getByLabel("Key filename",{exact:true}).fill("after-reload-key");
  await page.clock.fastForward(300);
  await page.evaluate(()=>{(window as any).__keyListFailure=true;});
  await afterReload.getByRole("button",{name:"Reload keys",exact:true}).click();
  await expect(afterReload.getByRole("alert",{name:"Local key list error"})).toContainText("local key vault is unavailable");
  await afterReload.getByLabel("Passphrase (optional)",{exact:true}).fill(passphrase);
  await afterReload.getByLabel("Confirm passphrase (optional)",{exact:true}).fill(passphrase);
  await expect(afterReload.getByRole("button",{name:"Create encrypted key",exact:true})).toBeDisabled();
  await expect(afterReload.getByText("No local keys are stored in this app yet.")).toHaveCount(0);
  await page.evaluate(()=>{(window as any).__keyListFailure=false;});
  await afterReload.getByRole("button",{name:"Retry key list",exact:true}).click();
  await page.clock.fastForward(300);
  await expect(afterReload.getByRole("button",{name:"Create encrypted key",exact:true})).toBeEnabled();
  await expect(reloadedCard).toBeVisible();
  await expect(reloadedCard.getByText(/SHA256:fixture/)).toBeVisible();
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(passphrase);
});

const quickSetupDraftKey=(id:string)=>`vps-pilot:quick-setup-draft:v1:${id}`;
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function seedQuickSetupDraft(page:import("@playwright/test").Page,key:string,draft:unknown){
  await page.evaluate(({key,draft})=>{
    const docs=JSON.parse(localStorage.getItem("__fixture_documents")??"{}");
    docs[key]=JSON.stringify(draft);
    localStorage.setItem("__fixture_documents",JSON.stringify(docs));
  },{key,draft});
  await page.reload();
}
async function openQuickSetupStep3(page:import("@playwright/test").Page,strategy:"existing"|"generate"){
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  if(strategy==="generate")await setup.getByRole("button",{name:/Generate a new key/}).click();
  return setup;
}
function quickSetupDraft(state:{strategy:"existing"|"generate",generatedKeyId?:string}= {strategy:"generate"}){
  return {version:1,step:3,administrator:{mode:"new",username:"deploy"},sshKey:state,access:{port:52022,ufw:"configure",recoveryAcknowledged:false,allowHttp:false,allowHttps:false,rules:[]},stack:{choice:"skip",engine:null},tools:{editor:"none",utilities:["git","curl","unzip"]},runtimes:[]};
}

test("Quick Setup validates filenames inline, ignores stale checks and keeps the old key on a race",async({page},testInfo)=>{
  const draftKey=quickSetupDraftKey(first);
  const missingKeyId="99999999-9999-4999-8999-999999999999";
  await seedQuickSetupDraft(page,draftKey,quickSetupDraft({strategy:"generate",generatedKeyId:missingKeyId}));
  const setup=await openQuickSetupStep3(page,"generate");
  await expect(setup.getByText(/saved key reference is not available/)).toBeVisible();
  const nameInput=setup.getByLabel("Key filename",{exact:true});
  await expect(nameInput).toBeVisible();
  const createPlain=setup.getByRole("button",{name:"Create key without passphrase",exact:true});
  await nameInput.fill("replacement-name");
  await page.clock.fastForward(300);
  await expect(createPlain).toBeEnabled();
  const generateCalls=()=>page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="app_setup_key_generate").length);
  await createPlain.click();
  const selectedCard=setup.getByRole("group",{name:"Selected local key"});
  await expect(selectedCard).toContainText("No passphrase");
  await page.clock.fastForward(300);
  const replacementId=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]).sshKey.generatedKeyId,draftKey);
  expect(replacementId).not.toBe(missingKeyId);
  expect(replacementId).toMatch(uuidPattern);

  await setup.getByRole("button",{name:"Create another key",exact:true}).click();
  const callsBeforeNameErrors=await generateCalls();
  const errorFor=async()=>{
    const describedBy=await nameInput.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    return setup.locator(`[id="${describedBy}"]`);
  };
  // Immediate frontend validation stays under the filename field.
  await nameInput.fill("x.pub");
  await expect(nameInput).toHaveAttribute("aria-invalid","true");
  await expect(await errorFor()).toContainText("without the .pub suffix");
  await expect(createPlain).toBeDisabled();
  // Both the private name and its .pub sidecar occupy the name.
  await page.evaluate(()=>localStorage.setItem("__fixture_setup_key_files",JSON.stringify(["taken","used.pub"])));
  await nameInput.fill("taken");
  await page.clock.fastForward(300);
  await expect(nameInput).toHaveAttribute("aria-invalid","true");
  await expect(await errorFor()).toContainText("already uses this key name");
  await expect(createPlain).toBeDisabled();
  await nameInput.fill("used");
  await page.clock.fastForward(300);
  await expect(nameInput).toHaveAttribute("aria-invalid","true");
  await expect(await errorFor()).toContainText("already uses this key name");
  await expect(createPlain).toBeDisabled();
  expect(await generateCalls()).toBe(callsBeforeNameErrors);
  await page.mouse.move(0,0);
  await page.screenshot({path:testInfo.outputPath("quick-setup-key-filename-error-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  await nameInput.scrollIntoViewIfNeeded();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.mouse.move(0,0);
  await page.screenshot({path:testInfo.outputPath("quick-setup-key-filename-error-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  // A held availability reply for the old name must never enable the current name.
  await page.evaluate(()=>{(window as any).__holdKeyNameCheck=true;});
  await nameInput.fill("free-held");
  await page.clock.fastForward(300);
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupKeys.nameChecksHeld().length)).toBe(1);
  await nameInput.fill("used");
  await page.clock.fastForward(300);
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupKeys.nameChecksHeld().length)).toBe(2);
  await page.evaluate(()=>{(window as any).__setupKeys.releaseNameCheck("used");});
  await expect(createPlain).toBeDisabled();
  await page.evaluate(()=>{(window as any).__setupKeys.releaseNameCheck("free-held");(window as any).__holdKeyNameCheck=false;});
  await expect(createPlain).toBeDisabled();
  await expect(nameInput).toHaveAttribute("aria-invalid","true");

  // A file appearing after the availability check must fail under the name.
  await nameInput.fill("race-name");
  await page.clock.fastForward(300);
  await expect(createPlain).toBeEnabled();
  const filesBeforeRace=await page.evaluate(()=>(window as any).__setupKeys.files() as string[]);
  await page.evaluate(()=>{
    const files=JSON.parse(localStorage.getItem("__fixture_setup_key_files")??"[]");
    files.push("race-name.pub");
    localStorage.setItem("__fixture_setup_key_files",JSON.stringify([...new Set(files)]));
  });
  await createPlain.click();
  await expect(nameInput).toHaveAttribute("aria-invalid","true");
  await expect(await errorFor()).toContainText("already uses this key name");
  await expect(selectedCard).toContainText("No passphrase");
  const afterRaceId=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]).sshKey.generatedKeyId,draftKey);
  expect(afterRaceId).toBe(replacementId);
  expect(await page.evaluate(()=>(window as any).__setupKeys.keys().some((key:any)=>key.path.endsWith("/race-name")))).toBe(false);
  expect(await page.evaluate(()=>(window as any).__setupKeys.files() as string[])).toEqual(expect.arrayContaining(["race-name.pub",...filesBeforeRace]));
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("passphrase");
});

test("Quick Setup creates an unencrypted named key and verifies it without an unlock dialog",async({page},testInfo)=>{
  const draftKey=quickSetupDraftKey(first);
  const setup=await openQuickSetupStep3(page,"generate");
  const nameInput=setup.getByLabel("Key filename",{exact:true});
  await nameInput.fill("friendly-vps");
  await page.clock.fastForward(300);
  const create=setup.getByRole("button",{name:"Create key without passphrase",exact:true});
  await expect(create).toBeEnabled();
  await create.click();
  const selectedCard=setup.getByRole("group",{name:"Selected local key"});
  await expect(selectedCard).toContainText("No passphrase");
  await expect(selectedCard).toContainText("/fixture/.ssh/friendly-vps");
  const plainKey=await page.evaluate(()=>(window as any).__setupKeys.keys().find((key:any)=>key.path.endsWith("/friendly-vps")));
  expect(plainKey?.encrypted).toBe(false);
  expect(plainKey?.path).toBe("/fixture/.ssh/friendly-vps");
  const files=await page.evaluate(()=>(window as any).__setupKeys.files() as string[]);
  expect(files).toEqual(expect.arrayContaining(["friendly-vps","friendly-vps.pub"]));
  await expect(selectedCard.getByRole("button",{name:"Backup key without passphrase",exact:true})).toBeVisible();
  await page.mouse.move(0,0);
  await page.screenshot({path:testInfo.outputPath("quick-setup-key-named-plaintext-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.mouse.move(0,0);
  await page.screenshot({path:testInfo.outputPath("quick-setup-key-named-plaintext-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  const access=setup.getByRole("region",{name:"Key login access",exact:true});
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(page.getByRole("dialog",{name:"Unlock selected key",exact:true})).toHaveCount(0);
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.proofs)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.verifyPassphraseState)).toBe("none");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_verify").length)).toBe(1);
  await expect(page.getByLabel(/password/i)).toHaveCount(0);

  await access.getByRole("button",{name:"Review SSH config",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review SSH config",exact:true});
  await expect(review).toContainText("IdentityFile ~/.ssh/friendly-vps");
  await expect(review).not.toContainText("IdentityFile ~/.ssh/vps-pilot_");
  await review.getByRole("button",{name:"Save to SSH config",exact:true}).click();
  await expect(access.getByRole("status",{name:"SSH config save result"})).toContainText("Saved");
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.saves)).toBe(1);

  const generateCalls=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="app_setup_key_generate").length);
  await setup.getByRole("button",{name:"Create another key",exact:true}).click();
  await page.clock.fastForward(300);
  await expect(nameInput).toHaveAttribute("aria-invalid","true");
  const describedBy=await nameInput.getAttribute("aria-describedby");
  await expect(setup.locator(`[id="${describedBy}"]`)).toContainText("already uses this key name");
  await expect(setup.getByRole("button",{name:"Create key without passphrase",exact:true})).toBeDisabled();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="app_setup_key_generate").length)).toBe(generateCalls);

  const selectedId=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]).sshKey.generatedKeyId,draftKey);
  await page.reload();
  const reloaded=await openQuickSetupStep3(page,"generate");
  await expect(reloaded.getByRole("group",{name:"Selected local key"})).toContainText("/fixture/.ssh/friendly-vps");
  expect(await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]).sshKey.generatedKeyId,draftKey)).toBe(selectedId);
});

test("Quick Setup existing-key picking preserves selection, persists only an opaque ID and verifies external keys",async({page})=>{
  const draftKey=quickSetupDraftKey(first);
  const setup=await openQuickSetupStep3(page,"existing");
  const readDraftSsh=async()=>{
    await page.clock.fastForward(300);
    return page.evaluate(k=>{
      const docs=JSON.parse(localStorage.getItem("__fixture_documents")??"{}");
      const raw=docs[k];
      if(typeof raw!=="string")return null;
      try{return JSON.parse(raw).sshKey;}catch{return null;}
    },draftKey);
  };
  const choose=setup.getByRole("button",{name:"Choose private key",exact:true});
  await expect(choose).toBeVisible();
  await page.evaluate(()=>{(window as any).__keySelectCancel=true;});
  await choose.click();
  await expect(setup.getByRole("status",{name:"Key activity"})).toContainText("previous selection was kept");
  expect(await page.evaluate(()=>(window as any).__setupKeys.keys().length)).toBe(0);
  await expect.poll(readDraftSsh).toEqual({strategy:"existing"});

  await page.evaluate(()=>{(window as any).__keySelectCancel=false;});
  await choose.click();
  const selectedCard=setup.getByRole("group",{name:"Selected local key"});
  await expect(selectedCard).toContainText("/fixture/keys/external key");
  await expect(selectedCard).toContainText("No passphrase");
  await expect(selectedCard).toContainText("Original file outside ~/.ssh");
  await page.clock.fastForward(300);
  const externalId=await page.evaluate(()=>((window as any).__setupKeys.keys()[0]?.keyId as string)??"");
  expect(externalId).toMatch(uuidPattern);
  await expect.poll(readDraftSsh).toEqual({strategy:"existing",existingKeyId:externalId});
  const draftSsh=await readDraftSsh();
  expect(draftSsh).toEqual({strategy:"existing",existingKeyId:externalId});
  expect(JSON.stringify(draftSsh)).not.toContain("/fixture/keys/external key");
  expect(JSON.stringify(draftSsh)).not.toMatch(/passphrase|secret/i);

  await page.evaluate(()=>{(window as any).__keySelectCancel=true;});
  await setup.getByRole("button",{name:"Choose a different private key",exact:true}).click();
  await expect(setup.getByRole("status",{name:"Key activity"})).toContainText("previous selection was kept");
  expect(await readDraftSsh()).toEqual({strategy:"existing",existingKeyId:externalId});
  await page.evaluate(()=>{(window as any).__keySelectCancel=false;(window as any).__keySelectFailure=true;});
  await setup.getByRole("button",{name:"Choose a different private key",exact:true}).click();
  await expect(setup.getByRole("alert",{name:"Key operation error"})).toContainText("previous selection was kept");
  expect(await readDraftSsh()).toEqual({strategy:"existing",existingKeyId:externalId});
  await page.evaluate(()=>{(window as any).__keySelectFailure=false;});

  await page.reload();
  const reloaded=await openQuickSetupStep3(page,"existing");
  await expect(reloaded.getByRole("group",{name:"Selected local key"})).toContainText("/fixture/keys/external key");
  expect(await readDraftSsh()).toEqual({strategy:"existing",existingKeyId:externalId});
  const access=reloaded.getByRole("region",{name:"Key login access",exact:true});
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(page.getByRole("dialog",{name:"Unlock selected key",exact:true})).toHaveCount(0);
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.verifyPassphraseState)).toBe("none");

  await access.getByRole("button",{name:"Review SSH config",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review SSH config",exact:true});
  await expect(review).toContainText('IdentityFile "/fixture/keys/external key"');
  await review.getByRole("button",{name:"Cancel",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupAccess.meta.rejects)).toBe(1);

  await page.evaluate(()=>{(window as any).__keySelectFixture={keyId:"55555555-5555-4555-8555-555555555555",fingerprint:"SHA256:fixtureExternalEncrypted",algorithm:"ssh-ed25519",encrypted:true,path:"/fixture/keys/encrypted key",location:"external"};});
  await reloaded.getByRole("button",{name:"Choose a different private key",exact:true}).click();
  await expect(reloaded.getByRole("group",{name:"Selected local key"})).toContainText("Encrypted");
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  await expect(unlock).toBeVisible();
  await unlock.getByLabel("Key passphrase").fill("short");
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.verifyPassphraseState)).toBe("provided");

  const heldId="66666666-6666-4666-8666-666666666666";
  await page.evaluate(id=>{(window as any).__holdKeySelect=true;(window as any).__keySelectFixture={keyId:id,fingerprint:"SHA256:fixtureHeldPicker",algorithm:"ssh-ed25519",encrypted:false,path:"/fixture/keys/held key",location:"external"};},heldId);
  await reloaded.getByRole("button",{name:"Choose a different private key",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupKeys.selectHeld().length)).toBe(1);
  await reloaded.getByRole("button",{name:/Generate a new key/}).click();
  await page.evaluate(()=>{(window as any).__setupKeys.releaseSelect();(window as any).__holdKeySelect=false;});
  await page.clock.fastForward(300);
  await expect.poll(readDraftSsh).toEqual({strategy:"generate"});
  const afterSwitch=await readDraftSsh();
  expect(afterSwitch).toEqual({strategy:"generate"});
  expect(JSON.stringify(afterSwitch)).not.toContain(heldId);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_connect","ssh_configuration_snapshot"].includes(call.cmd)).length)).toBe(0);
});

async function openStandardKeyAccess(page:import("@playwright/test").Page,passphrase:string){
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await setup.getByRole("button",{name:/Generate a new key/}).click();
  await setup.getByLabel("Passphrase (optional)",{exact:true}).fill(passphrase);
  await setup.getByLabel("Confirm passphrase (optional)",{exact:true}).fill(passphrase);
  await setup.getByRole("button",{name:"Create encrypted key",exact:true}).click();
  const selectedCard=setup.getByRole("group",{name:"Selected local key"});
  await expect(selectedCard).toBeVisible();
  const access=setup.getByRole("region",{name:"Key login access",exact:true});
  await expect(access).toBeVisible();
  return {setup,selectedCard,access};
}

test("Quick Setup proves key login explicitly and saves only a reviewed SSH config entry",async({page},testInfo)=>{
  const passphrase="access fixture passphrase";
  const {setup,selectedCard,access}=await openStandardKeyAccess(page,passphrase);
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login not verified");
  await expect(access).toContainText("Current account: tester@alpha.invalid:22");
  await expect(access).toContainText("Current access");
  await expect(access).toContainText("Planned access");
  await expect(access).toContainText("deploy@alpha.invalid:52022");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd.startsWith("ssh_setup_")))).toHaveLength(0);

  await page.evaluate(()=>{(window as any).__holdKeyExport=true;});
  await selectedCard.getByRole("button",{name:"Backup encrypted key",exact:true}).click();
  await expect(access.getByRole("button",{name:"Test key on current connection",exact:true})).toBeDisabled();
  await page.evaluate(()=>{(window as any).__releaseKeyExport?.();(window as any).__holdKeyExport=false;});
  await expect(access.getByRole("button",{name:"Test key on current connection",exact:true})).toBeEnabled();

  await page.evaluate(()=>{(window as any).__setupVerifyFailure=true;});
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  const wrong="wrong access fixture secret";
  await unlock.getByLabel("Key passphrase").fill(wrong);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(unlock.getByRole("alert")).toContainText("rejected the selected key");
  await expect(unlock.getByRole("alert")).toContainText("tester@alpha.invalid:22");
  await expect(unlock.getByRole("alert")).toContainText("may not be installed");
  await expect(unlock.getByRole("alert")).toContainText("does not install it");
  await expect(unlock.getByRole("alert")).toContainText("session and saved connection are unchanged");
  await expect(unlock.getByRole("alert")).toContainText("exact cause is not confirmed");
  await expect(unlock.getByLabel("Key passphrase")).toHaveValue("");
  expect(await page.evaluate(secret=>JSON.stringify(localStorage).includes(secret),wrong)).toBe(false);
  expect(await page.evaluate(secret=>JSON.stringify((window as any).__calls).includes(secret),wrong)).toBe(false);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.proofs)).toBe(0);
  await unlock.getByRole("button",{name:"Cancel",exact:true}).click();
  await expect(unlock).toHaveCount(0);

  await page.evaluate(()=>{(window as any).__setupVerifyFailure=false;});
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
  await expect(access).toContainText("proof valid until");
  await expect(access).toContainText("SHA256:fixture");
  await expect(unlock).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.proofs)).toBe(1);
  const verifyCall=await page.evaluate(()=>(window as any).__calls.find((call:any)=>call.cmd==="ssh_setup_key_verify"));
  expect(verifyCall).toMatchObject({username:"tester",port:22});
  expect(verifyCall?.port).not.toBe(52022);
  expect(verifyCall?.username).not.toBe("deploy");
  expect(await page.evaluate(secret=>JSON.stringify(localStorage).includes(secret),passphrase)).toBe(false);
  expect(await page.evaluate(secret=>JSON.stringify((window as any).__calls).includes(secret),passphrase)).toBe(false);

  const alias=access.getByLabel("SSH config alias",{exact:true});
  await expect(alias).toHaveValue(/^vps-pilot-alpha/);
  await alias.fill("fixture-alpha");
  await page.mouse.move(0,0);
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
  await access.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("quick-setup-access-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await access.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("quick-setup-access-narrow.png")});
  await page.setViewportSize({width:1366,height:900});
  await page.mouse.move(0,0);

  await access.getByRole("button",{name:"Review SSH config",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review SSH config",exact:true});
  await expect(review).toContainText("Host fixture-alpha");
  await expect(review).toContainText("HostName alpha.invalid");
  await expect(review).toContainText("User tester");
  await expect(review).toContainText("Port 22");
  await expect(review).not.toContainText("Port 52022");
  const selectedKeyPath=await page.evaluate(()=>((window as any).__setupKeys.keys()[0]?.path as string)??"");
  const selectedKeyName=selectedKeyPath.split("/").pop()??"";
  expect(selectedKeyName).toBeTruthy();
  await expect(review).toContainText(`IdentityFile ~/.ssh/${selectedKeyName}`);
  await expect(review).toContainText(`# vps-pilot:begin ${first}`);
  await expect(review).toContainText(`# vps-pilot:end ${first}`);
  await expect(review).toContainText("Host *");
  await expect(review).toContainText("protected backup");
  const saveButton=review.getByRole("button",{name:"Save to SSH config",exact:true});
  await expect(saveButton).toBeEnabled();
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.saves)).toBe(0);
  const desktopReviewBox=await review.boundingBox();
  expect(desktopReviewBox).not.toBeNull();
  expect(desktopReviewBox!.width).toBeLessThanOrEqual(512);
  expect(desktopReviewBox!.x+desktopReviewBox!.width).toBeLessThanOrEqual(1366);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-access-review.png")});
  await page.setViewportSize({width:430,height:900});
  const narrowReviewBox=await review.boundingBox();
  expect(narrowReviewBox).not.toBeNull();
  expect(narrowReviewBox!.x).toBeGreaterThanOrEqual(0);
  expect(narrowReviewBox!.x+narrowReviewBox!.width).toBeLessThanOrEqual(430);
  const narrowSaveBox=await saveButton.boundingBox();
  expect(narrowSaveBox).not.toBeNull();
  expect(narrowSaveBox!.x).toBeGreaterThanOrEqual(0);
  expect(narrowSaveBox!.x+narrowSaveBox!.width).toBeLessThanOrEqual(430);
  expect(narrowSaveBox!.y+narrowSaveBox!.height).toBeLessThanOrEqual(900);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await saveButton.focus();
  await expect(saveButton).toBeFocused();
  await page.screenshot({path:testInfo.outputPath("quick-setup-access-review-narrow.png")});
  await page.setViewportSize({width:1366,height:900});
  await review.getByRole("button",{name:"Cancel",exact:true}).click();
  await expect(review).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupAccess.meta.rejects)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.saves)).toBe(0);

  await access.getByRole("button",{name:"Review SSH config",exact:true}).click();
  await expect(review).toContainText("Host fixture-alpha");
  await review.getByRole("button",{name:"Save to SSH config",exact:true}).click();
  const saved=access.getByRole("status",{name:"SSH config save result"});
  await expect(saved).toContainText("Saved fixture-alpha to ~/.ssh/config");
  await expect(saved).toContainText("Protected backup");
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.saves)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.savedAliases)).toEqual(["fixture-alpha"]);
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("fixture-alpha");
  expect(await page.evaluate(secret=>JSON.stringify(localStorage).includes(secret),passphrase)).toBe(false);
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  const draft=await page.evaluate(k=>JSON.stringify(JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k])),draftKey);
  expect(draft).not.toContain(passphrase);

  const hostCallsBefore=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_config_hosts").length);
  await page.getByRole("button",{name:"New VPS tab",exact:true}).click();
  await page.getByRole("textbox",{name:"Search connections",exact:true}).fill("fixture-alpha");
  await expect(page.getByRole("button",{name:"Open fixture-alpha",exact:true})).toBeVisible();
  const hostCallsAfter=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_config_hosts").length);
  expect(hostCallsAfter).toBeGreaterThan(hostCallsBefore);
  await page.keyboard.press("Escape");
  expect(await page.evaluate(()=>(window as any).__calls.some((call:any)=>["ssh_connect","ssh_disconnect"].includes(call.cmd)))).toBe(false);
  await page.getByRole("button",{name:"Show command console",exact:true}).click();
  await expect(page.getByRole("region",{name:"Fixture Alpha command console"})).not.toContainText(passphrase);
  await page.screenshot({path:testInfo.outputPath("quick-setup-access-saved.png")});
});

test("Quick Setup key-login rejection names the current tester:22 account and offers no planned access or mutation",async({page},testInfo)=>{
  const passphrase="rejected current fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await expect(access).toContainText("Current account: tester@alpha.invalid:22");
  await expect(access).toContainText("deploy@alpha.invalid:52022");
  await page.evaluate(()=>{(window as any).__setupVerifyFailure=true;});
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const alert=unlock.getByRole("alert");
  await expect(alert).toContainText("rejected the selected key");
  await expect(alert).toContainText("tester@alpha.invalid:22");
  await expect(alert).toContainText("may not be installed");
  await expect(alert).toContainText("does not install it");
  await expect(alert).toContainText("session and saved connection are unchanged");
  await expect(alert).toContainText("exact cause is not confirmed");
  await unlock.getByRole("button",{name:"Cancel",exact:true}).click();
  await expect(unlock).toHaveCount(0);
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login not verified");
  await expect(access.getByRole("alert")).toContainText("tester@alpha.invalid:22");
  await expect(access.getByRole("button",{name:"Review SSH config",exact:true})).toHaveCount(0);
  await expect(access.getByRole("button",{name:"Verify new access",exact:true})).toHaveCount(0);
  const verify=await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_verify"));
  expect(verify).toHaveLength(1);
  expect(verify[0]).toMatchObject({username:"tester",port:22});
  expect(verify[0]?.port).not.toBe(52022);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_setup_config_review","ssh_setup_config_save","ssh_action_execute","ssh_terminal_input","ssh_connect","ssh_disconnect"].includes(call.cmd)))).toHaveLength(0);
  await page.mouse.move(0,0);
  await page.screenshot({path:testInfo.outputPath("quick-setup-current-rejected.png")});
  await page.setViewportSize({width:430,height:900});
  await access.scrollIntoViewIfNeeded();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-current-rejected-narrow.png")});
});

test("Quick Setup key-login expiry clears an open SSH config review without saving",async({page})=>{
  await page.evaluate(()=>{(window as any).__setupAccessExpiryMs=2000;});
  const passphrase="expiry fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
  await access.getByRole("button",{name:"Review SSH config",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review SSH config",exact:true});
  await expect(review.getByRole("button",{name:"Save to SSH config",exact:true})).toBeEnabled();
  await page.clock.fastForward(2500);
  await expect(review).toHaveCount(0);
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login not verified");
  await expect(access.getByRole("button",{name:"Review SSH config",exact:true})).toHaveCount(0);
  await expect(access.getByRole("status",{name:"Key login activity"})).toContainText("expired");
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.saves)).toBe(0);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.rejects)).toBe(1);
});

test("held key-login verification is discarded on disconnect without leaving the access busy",async({page})=>{
  const passphrase="held verify fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await page.evaluate(()=>{(window as any).__holdSetupVerify=true;});
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupAccess.verifyHeld().length)).toBe(1);
  // The unlock dialog makes the background inert, so match those controls in the DOM.
  await expect(page.locator("button",{hasText:"Reload keys"})).toBeDisabled();
  await expect(page.locator("button",{hasText:"Backup encrypted key"})).toBeDisabled();
  await expect(page.locator("button",{hasText:"Create another key"})).toBeDisabled();
  await page.evaluate(()=>{(window as any).__configurationDisconnected=true;});
  await page.clock.fastForward(2100);
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login not verified");
  await expect(access.getByRole("button",{name:"Test key on current connection",exact:true})).toBeDisabled();
  await page.evaluate(()=>(window as any).__setupAccess.releaseVerify());
  await page.clock.fastForward(1000);
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login not verified");
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.proofs)).toBe(1);
  await page.evaluate(()=>{(window as any).__configurationDisconnected=false;(window as any).__connectionGeneration=2;(window as any).__holdSetupVerify=false;});
  await page.clock.fastForward(2100);
  await expect(access.getByRole("button",{name:"Test key on current connection",exact:true})).toBeEnabled();
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
});

test("dismissing or invalidating a pending SSH config review rejects its late native reply",async({page})=>{
  const passphrase="held review fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");

  await page.evaluate(()=>{(window as any).__holdSetupReview=true;});
  await access.getByRole("button",{name:"Review SSH config",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review SSH config",exact:true});
  await expect(review.getByRole("status")).toContainText("Preparing the reviewed entry");
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupAccess.reviewHeld().length)).toBe(1);
  await review.getByRole("button",{name:"Cancel",exact:true}).click();
  await expect(review).toHaveCount(0);
  await page.evaluate(()=>(window as any).__setupAccess.releaseReview());
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupAccess.meta.rejects)).toBe(1);
  await expect(review).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.saves)).toBe(0);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.reviews)).toBe(1);

  await access.getByRole("button",{name:"Review SSH config",exact:true}).click();
  await expect(review.getByRole("status")).toContainText("Preparing the reviewed entry");
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupAccess.reviewHeld().length)).toBe(1);
  await page.evaluate(()=>{(window as any).__configurationDisconnected=true;});
  await page.clock.fastForward(2100);
  await expect(review).toHaveCount(0);
  await page.evaluate(()=>(window as any).__setupAccess.releaseReview());
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupAccess.meta.rejects)).toBe(2);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.saves)).toBe(0);
  expect(await page.evaluate(secret=>JSON.stringify(localStorage).includes(secret),passphrase)).toBe(false);
  expect(await page.evaluate(secret=>JSON.stringify((window as any).__calls).includes(secret),passphrase)).toBe(false);
});

test("expired SSH config review cannot save before its timer fires",async({page})=>{
  const passphrase="stale save fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
  await access.getByRole("button",{name:"Review SSH config",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review SSH config",exact:true});
  const saveButton=review.getByRole("button",{name:"Save to SSH config",exact:true});
  await expect(saveButton).toBeEnabled();
  // Simulate a clock jump between render and click, in one browser task. This
  // tests the handler guard without forcing a disabled button or firing timers.
  await saveButton.evaluate(button=>{
    const original=Date.now;
    Date.now=()=>original()+180000;
    try{(button as HTMLButtonElement).click();}
    finally{Date.now=original;}
  });
  await expect(review).toHaveCount(0);
  await expect(access.getByRole("alert",{name:"SSH config review error"})).toContainText("stale or expired");
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.saves)).toBe(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_config_save"))).toHaveLength(0);
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupAccess.meta.rejects)).toBe(1);
});

test("Quick Setup reviews and installs the selected public key only after explicit confirmation then verifies key login separately",async({page},testInfo)=>{
  const passphrase="install fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await expect(access).toContainText("Current account: tester@alpha.invalid:22");
  await expect(access).toContainText("deploy@alpha.invalid:52022");
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login not verified");
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(0);

  await access.getByRole("button",{name:"Install public key",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await expect(review).toBeVisible();
  await expect(review).toContainText("alpha.invalid");
  await expect(review).toContainText("Current account");
  await expect(review).toContainText("tester");
  await expect(review).toContainText("22");
  await expect(review).toContainText("/home/tester/.ssh/authorized_keys");
  await expect(review).toContainText("SHA256:fixture");
  await expect(review).toContainText("Existing keys are backed up on the server before the new key is appended.");
  await expect(review).toContainText("Add the selected public key for tester.");
  await expect(review.getByText(/fixed public-key installer/)).toHaveCount(0);
  await review.getByRole("button",{name:"Show exact command",exact:true}).click();
  await expect(review.getByText("python3 [fixed public-key installer] --append /home/tester/.ssh/authorized_keys",{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_apply"))).toHaveLength(0);
  await expect(page.locator("button",{hasText:"Reload keys"})).toBeDisabled();
  await expect(page.locator("button",{hasText:"Backup encrypted key"})).toBeDisabled();
  await expect(page.locator("button",{hasText:"Create another key"})).toBeDisabled();
  await expect(page.getByRole("button",{name:"Test key on current connection",exact:true,includeHidden:true})).toBeDisabled();
  await expect(access.getByRole("button",{name:"Review SSH config",exact:true})).toHaveCount(0);

  await page.mouse.move(0,0);
  await page.setViewportSize({width:1366,height:900});
  await page.screenshot({path:testInfo.outputPath("quick-setup-key-install-review.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const narrowReview=await review.boundingBox();
  expect(narrowReview).not.toBeNull();
  expect(narrowReview!.x).toBeGreaterThanOrEqual(0);
  expect(narrowReview!.x+narrowReview!.width).toBeLessThanOrEqual(430);
  await page.screenshot({path:testInfo.outputPath("quick-setup-key-install-review-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  await review.getByRole("button",{name:"Install key for tester",exact:true}).click();
  await expect(review).toHaveCount(0);
  const result=access.getByRole("status",{name:"Key installation result"});
  await expect(result).toContainText("Installed the public key for tester@alpha.invalid:22.");
  await expect(result).toContainText("/home/tester/.ssh/authorized_keys.vps-pilot-backup-fixture");
  await expect(result).toContainText("Test key login on the current connection to verify access.");
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login not verified");
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.appliedReviewIds)).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__setupAccess.meta.proofs)).toBe(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_setup_config_review","ssh_setup_config_save","ssh_action_execute","ssh_terminal_open","ssh_terminal_input","ssh_connect","ssh_disconnect"].includes(call.cmd)))).toEqual([]);

  await access.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("quick-setup-key-install-result.png")});
  await page.setViewportSize({width:430,height:900});
  await access.scrollIntoViewIfNeeded();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-key-install-result-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
  const verifyCall=await page.evaluate(()=>(window as any).__calls.find((call:any)=>call.cmd==="ssh_setup_key_verify"));
  expect(verifyCall).toMatchObject({username:"tester",port:22});
  expect(verifyCall?.port).not.toBe(52022);
});

test("Quick Setup closing an installation review rejects it and an already-installed key never applies again",async({page})=>{
  const passphrase="already present fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await access.getByRole("button",{name:"Install public key",exact:true}).click();
  let review=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await expect(review).toBeVisible();
  await review.getByRole("button",{name:"Close",exact:true}).last().click();
  await expect(review).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.meta.rejects)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_apply"))).toHaveLength(0);

  await page.evaluate(()=>{(window as any).__installAlreadyPresent=true;});
  await access.getByRole("button",{name:"Install public key",exact:true}).click();
  review=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await expect(review).toContainText("already installed for tester");
  await expect(review).toContainText("No duplicate key will be added.");
  await expect(review.getByRole("button",{name:"Install key for tester",exact:true})).toHaveCount(0);
  await review.getByRole("button",{name:"Close",exact:true}).last().click();
  await expect(review).toHaveCount(0);
  await expect(access.getByRole("status",{name:"Key installation notice"})).toContainText("already installed for tester");
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.meta.rejects)).toBe(2);
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_apply"))).toHaveLength(0);
});

test("Quick Setup installation review expiry and a delayed clock jump both block apply",async({page})=>{
  await page.evaluate(()=>{(window as any).__setupInstallExpiryMs=2000;});
  const passphrase="install expiry fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await access.getByRole("button",{name:"Install public key",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await expect(review.getByRole("button",{name:"Install key for tester",exact:true})).toBeEnabled();
  await page.clock.fastForward(2500);
  await expect(review).toHaveCount(0);
  await expect(access.getByRole("alert",{name:"Key installation error"})).toContainText("expired");
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(0);
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.meta.rejects)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_apply"))).toHaveLength(0);

  await page.evaluate(()=>{delete (window as any).__setupInstallExpiryMs;});
  await access.getByRole("button",{name:"Install public key",exact:true}).click();
  await expect(review).toBeVisible();
  const confirm=review.getByRole("button",{name:"Install key for tester",exact:true});
  await expect(confirm).toBeEnabled();
  await confirm.evaluate(button=>{
    const original=Date.now;
    Date.now=()=>original()+180000;
    try{(button as HTMLButtonElement).click();}
    finally{Date.now=original;}
  });
  await expect(review).toHaveCount(0);
  await expect(access.getByRole("alert",{name:"Key installation error"})).toContainText("stale or expired");
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_apply"))).toHaveLength(0);
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.meta.rejects)).toBe(2);
});

test("Quick Setup rejects late installation reviews and reports an apply interrupted by disconnect as uncertain",async({page})=>{
  const passphrase="install late fixture passphrase";
  const {access}=await openStandardKeyAccess(page,passphrase);
  await access.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  const unlock=page.getByRole("dialog",{name:"Unlock selected key",exact:true});
  await unlock.getByLabel("Key passphrase").fill(passphrase);
  await unlock.getByRole("button",{name:"Test key on current connection",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key login status"})).toHaveText("Current connection key login verified");
  await expect(access.getByRole("button",{name:"Review SSH config",exact:true})).toBeVisible();

  await page.evaluate(()=>{(window as any).__holdInstallReview=true;});
  await access.getByRole("button",{name:"Install public key",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await expect(review.getByRole("status")).toContainText("Preparing the installation review");
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.reviewHeld().length)).toBe(1);
  await expect(page.getByRole("button",{name:"Test key on current connection",exact:true,includeHidden:true})).toBeDisabled();
  await expect(access.getByRole("button",{name:"Review SSH config",exact:true})).toHaveCount(0);
  await expect(page.locator("button",{hasText:"Reload keys"})).toBeDisabled();
  await review.getByRole("button",{name:"Close",exact:true}).last().click();
  await expect(review).toHaveCount(0);
  await page.evaluate(()=>(window as any).__setupInstall.releaseReview());
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.meta.rejects)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(0);

  await access.getByRole("button",{name:"Install public key",exact:true}).click();
  await expect(review.getByRole("status")).toContainText("Preparing the installation review");
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.reviewHeld().length)).toBe(1);
  await page.evaluate(()=>{(window as any).__configurationDisconnected=true;});
  await page.clock.fastForward(2100);
  await expect(review).toHaveCount(0);
  await expect(access.getByRole("alert",{name:"Key installation error"})).toContainText("changed");
  await page.evaluate(()=>(window as any).__setupInstall.releaseReview());
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.meta.rejects)).toBe(2);
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(0);

  await page.evaluate(()=>{(window as any).__configurationDisconnected=false;(window as any).__connectionGeneration=2;(window as any).__holdInstallReview=false;});
  await page.clock.fastForward(2100);
  await page.evaluate(()=>{(window as any).__holdInstallApply=true;});
  await access.getByRole("button",{name:"Install public key",exact:true}).click();
  await expect(review).toBeVisible();
  await review.getByRole("button",{name:"Install key for tester",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__setupInstall.applyHeld())).toBe(true);
  await page.evaluate(()=>{(window as any).__configurationDisconnected=true;});
  await page.clock.fastForward(2100);
  await expect(review).toBeVisible();
  await page.evaluate(()=>(window as any).__setupInstall.releaseApply());
  await expect(review.getByRole("alert")).toContainText("outcome is not confirmed");
  await expect(access.getByRole("status",{name:"Key installation result"})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__setupInstall.meta.applies)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_apply"))).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_review"))).toHaveLength(3);
  await page.clock.fastForward(3000);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_apply"))).toHaveLength(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_setup_config_save","ssh_action_execute","ssh_terminal_open","ssh_terminal_input"].includes(call.cmd)))).toEqual([]);
});

test("Quick Setup clears reviewed administrator credentials when the workspace is hidden",async({page},testInfo)=>{
  const {admin}=await openRootKeyAccess(page,"fixture-encrypted-key");
  const secret="fixture-only-Password-9!";
  await admin.getByRole("button",{name:"Create administrator",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review new administrator",exact:true});
  await review.getByLabel("New administrator sudo password").fill(secret);
  await page.screenshot({path:testInfo.outputPath("administrator-review.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("administrator-review-narrow.png")});
  // App navigation can change while a dialog is open (for example a global
  // navigation action). Exercise the visibility boundary directly.
  await page.evaluate(()=>(document.querySelector('button[aria-label="Fleet home"]') as HTMLButtonElement).click());
  await expect(review).toHaveCount(0);
  await page.getByRole("tab",{name:/Root Fixture/}).click();
  await admin.getByRole("button",{name:"Create administrator",exact:true}).click();
  await expect(review.getByLabel("New administrator sudo password")).toHaveValue("");
  await review.getByRole("button",{name:"Cancel",exact:true}).click();
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(secret);
  expect(await page.evaluate(()=>JSON.stringify((window as any).__calls))).not.toContain(secret);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_admin_apply"))).toHaveLength(0);
});

test("Quick Setup plans protected SSH, HTTP/HTTPS and validated custom firewall rules without remote actions",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 3: SSH & firewall",exact:true}).click();
  const table=setup.getByRole("table",{name:/Planned firewall allow rules/});
  await expect(table).toContainText("22");
  await expect(table).toContainText("52022");
  await expect(table).toContainText("Any IPv4/IPv6");
  await expect(table).toContainText("Protected");
  await expect(setup.locator("select")).toHaveCount(0);

  const http=setup.getByRole("checkbox",{name:"Allow HTTP (port 80)",exact:true});
  const https=setup.getByRole("checkbox",{name:"Allow HTTPS (port 443)",exact:true});
  await http.check();
  await https.check();
  const port=setup.getByLabel("Port",{exact:true});
  await port.fill("65536");
  await setup.getByRole("button",{name:"Add rule",exact:true}).click();
  await expect(setup.getByRole("alert")).toContainText("1 to 65535");
  await port.fill("8080");
  await setup.getByRole("button",{name:"Add rule",exact:true}).click();
  await setup.getByRole("button",{name:"udp",exact:true}).click();
  await port.fill("53");
  await setup.getByRole("button",{name:"Add rule",exact:true}).click();
  await setup.getByRole("button",{name:"tcp",exact:true}).click();
  await port.fill("8080");
  await setup.getByRole("button",{name:"Add rule",exact:true}).click();
  await expect(setup.getByRole("alert")).toContainText("already listed");
  await port.fill("52022");
  await setup.getByRole("button",{name:"Add rule",exact:true}).click();
  await expect(table.getByRole("row",{name:/52022/})).toHaveCount(1);
  await setup.getByRole("button",{name:"Remove 52022/tcp custom rule",exact:true}).click();
  await expect(table.getByRole("row",{name:/52022/})).toHaveCount(1);
  await setup.getByRole("button",{name:"Remove 8080/tcp custom rule",exact:true}).click();
  await expect(setup.getByRole("button",{name:/Remove 8080\/tcp/})).toHaveCount(0);

  await setup.getByRole("button",{name:/Keep the current firewall/}).click();
  await expect(setup.getByRole("table")).toHaveCount(0);
  await expect(setup).toContainText("No planned rule changes");
  await expect(http).toBeChecked();
  await setup.getByRole("button",{name:/Configure a restrictive UFW plan/}).click();
  await expect(table).toBeVisible();
  await expect(http).toBeChecked();
  await expect(https).toBeChecked();
  await page.clock.fastForward(300);
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("quick-setup-firewall-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  await table.scrollIntoViewIfNeeded();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-firewall-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  await page.reload();
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const reloaded=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(reloaded.getByRole("button",{name:"Step 3: SSH & firewall",exact:true})).toHaveAttribute("aria-current","step");
  await expect(reloaded.getByRole("checkbox",{name:"Allow HTTP (port 80)",exact:true})).toBeChecked();
  await expect(reloaded.getByRole("checkbox",{name:"Allow HTTPS (port 443)",exact:true})).toBeChecked();
  await expect(reloaded.getByRole("table",{name:/Planned firewall allow rules/})).toContainText("udp");
  await expect(reloaded.getByRole("table",{name:/Planned firewall allow rules/})).toContainText("53");
  const stored=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),draftKey);
  expect(stored.access).toMatchObject({allowHttp:true,allowHttps:true,rules:[{port:53,protocol:"udp"}]});

  await reloaded.getByRole("button",{name:"Step 8: Review and finish",exact:true}).click();
  await expect(reloaded).toContainText("Any IPv4/IPv6 (planned)");
  await expect(reloaded).toContainText("Inbound deny · outbound allow");
  await expect(reloaded).toContainText("53/udp");
  await expect(reloaded).toContainText("22/tcp (protected)");
  await expect(reloaded).toContainText("52022/tcp (protected)");
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>["ssh_connect","ssh_action_execute"].includes(call.cmd)))).toEqual([]);
});

test("Quick Setup keeps stack choices source-free and Review shows selected sources directly",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 4: Application stack",exact:true}).click();
  await expect(setup.getByRole("button",{name:/^Source for /})).toHaveCount(0);
  await expect(setup.getByRole("link",{name:/official documentation/})).toHaveCount(0);
  await expect(setup).not.toContainText("Planned source only.");

  await setup.getByRole("button",{name:/^Dokploy/}).click();
  await setup.getByRole("button",{name:/^Container foundation/}).click();
  await setup.getByRole("button",{name:"Docker",exact:true}).click();
  await expect(setup.getByRole("button",{name:/^Source for /})).toHaveCount(0);
  await expect(setup.getByRole("link",{name:/official documentation/})).toHaveCount(0);

  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  for(const name of ["tmux","bat","eza","rsync","direnv"]){
    await expect(setup.getByRole("checkbox",{name,exact:true})).not.toBeChecked();
  }
  await setup.getByRole("button",{name:/Neovim \+ LazyVim/}).click();
  await setup.getByRole("checkbox",{name:"tmux",exact:true}).check();
  const neovimSource=setup.getByRole("button",{name:"Source for Neovim",exact:true});
  await neovimSource.click();
  await expect(setup.getByRole("link",{name:"Neovim official documentation",exact:true})).toHaveAttribute("href","https://github.com/neovim/neovim/releases");
  await setup.getByRole("button",{name:"Source for LazyVim starter",exact:true}).click();
  await expect(setup.getByRole("link",{name:"LazyVim starter official documentation 1",exact:true})).toHaveAttribute("href","https://www.lazyvim.org/installation");
  const tmuxSource=setup.getByRole("button",{name:"Source for tmux",exact:true});
  await tmuxSource.click();
  await expect(setup.getByRole("link",{name:"tmux official documentation",exact:true})).toHaveAttribute("href","https://github.com/tmux/tmux");
  await page.screenshot({path:testInfo.outputPath("quick-setup-sources-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-sources-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await expect(setup.getByRole("button",{name:/^Source for /})).toHaveCount(0);
  await setup.getByRole("checkbox",{name:"uv",exact:true}).check();
  await setup.getByRole("checkbox",{name:"Python",exact:true}).check();
  await setup.getByRole("checkbox",{name:"Go",exact:true}).check();

  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await expect(setup.getByRole("heading",{name:"Planned installation sources",exact:true})).toBeVisible();
  await expect(setup.getByRole("button",{name:/^Source for /})).toHaveCount(0);
  await expect(setup.getByRole("link",{name:"Docker Engine installation",exact:true})).toHaveAttribute("href","https://docs.docker.com/engine/install/");
  await expect(setup.getByRole("link",{name:"tmux project",exact:true})).toHaveAttribute("href","https://github.com/tmux/tmux");
  await expect(setup.getByRole("link",{name:"Neovim releases",exact:true})).toHaveAttribute("href","https://github.com/neovim/neovim/releases");
  await expect(setup.getByRole("link",{name:"uv installation",exact:true})).toHaveAttribute("href","https://docs.astral.sh/uv/getting-started/installation/");
  await expect(setup.getByRole("link",{name:"Python on Unix",exact:true})).toHaveAttribute("href","https://docs.python.org/3/using/unix.html");
  await expect(setup.getByRole("link",{name:"Official Python downloads",exact:true})).toHaveAttribute("href","https://www.python.org/downloads/");
  await expect(setup.getByRole("link",{name:"Go installation",exact:true})).toHaveAttribute("href","https://go.dev/doc/install");
  await expect(setup.getByRole("link",{name:"Official Go downloads",exact:true})).toHaveAttribute("href","https://go.dev/dl/");
  await expect(setup).toContainText("Exact install commands stay unavailable");
  const scroller=page.getByRole("main",{name:"Fixture Alpha: Connection",exact:true});
  const steps=setup.getByRole("navigation",{name:"Quick Setup steps",exact:true});
  await scroller.evaluate(el=>{el.scrollTop=600;});
  await expect.poll(()=>scroller.evaluate(el=>el.scrollTop)).toBeGreaterThan(500);
  const pinned=await steps.boundingBox();
  const viewport=await scroller.boundingBox();
  expect(pinned).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(pinned!.y).toBeGreaterThanOrEqual(viewport!.y);
  expect(pinned!.y+pinned!.height).toBeLessThan(viewport!.y+viewport!.height);
  await scroller.evaluate(el=>{el.scrollTop=900;});
  await expect.poll(()=>scroller.evaluate(el=>el.scrollTop)).toBeGreaterThan(800);
  await expect.poll(async()=>{
    const sidebar=await steps.boundingBox();
    return sidebar ? Math.abs(sidebar.y-pinned!.y) : 999;
  }).toBeLessThan(4);
  await page.screenshot({path:testInfo.outputPath("quick-setup-sticky-steps.png")});
  await scroller.evaluate(el=>{el.scrollTop=0;});
  await page.clock.fastForward(300);

  await page.reload();
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const reloaded=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(reloaded.getByRole("button",{name:"Step 8: Review and finish",exact:true})).toHaveAttribute("aria-current","step");
  await expect(reloaded.getByRole("link",{name:"Python on Unix",exact:true})).toBeVisible();
  await reloaded.getByRole("button",{name:"Step 5: Developer tools",exact:true}).click();
  await expect(reloaded.getByRole("checkbox",{name:"tmux",exact:true})).toBeChecked();
  await expect(reloaded.getByRole("checkbox",{name:"direnv",exact:true})).not.toBeChecked();
});

test("Quick Setup runtime cards group JavaScript, Python and Go and keep optional choices off",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools"});
  const draftKey=`vps-pilot:quick-setup-draft:v1:${first}`;
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 4: Application stack",exact:true}).click();
  await setup.getByRole("button",{name:/^JavaScript \/ PM2/}).click();
  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await setup.getByRole("button",{name:"Next step",exact:true}).click();

  await expect(setup.getByRole("heading",{name:"JavaScript / TypeScript",exact:true})).toBeVisible();
  await expect(setup.getByRole("heading",{name:"Python",exact:true})).toBeVisible();
  await expect(setup.getByRole("heading",{name:"Go",exact:true})).toBeVisible();
  for(const name of ["Bun","uv","Python","Go"]){
    await expect(setup.getByRole("checkbox",{name,exact:true})).not.toBeChecked();
  }
  const node=setup.getByRole("checkbox",{name:/NVM \+ Node\.js/});
  await expect(node).toBeChecked();
  await expect(node).toBeDisabled();
  await expect(setup).toContainText("Node.js through NVM");

  await setup.getByRole("checkbox",{name:"Bun",exact:true}).check();
  await setup.getByRole("checkbox",{name:"uv",exact:true}).check();
  await setup.getByRole("checkbox",{name:"Python",exact:true}).check();
  await setup.getByRole("checkbox",{name:"Go",exact:true}).check();
  await expect(node).toBeChecked();
  await expect(node).toBeDisabled();
  await page.mouse.move(0,0);
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
  await page.screenshot({path:testInfo.outputPath("quick-setup-runtimes-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-runtimes-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  await setup.getByRole("button",{name:"Next step",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Step 8: Review and finish",exact:true})).toHaveAttribute("aria-current","step");
  for(const [name,href] of [
    ["Bun installation","https://bun.sh/docs/installation"],
    ["uv installation","https://docs.astral.sh/uv/getting-started/installation/"],
    ["Python on Unix","https://docs.python.org/3/using/unix.html"],
    ["Official Python downloads","https://www.python.org/downloads/"],
    ["Go installation","https://go.dev/doc/install"],
    ["Official Go downloads","https://go.dev/dl/"],
  ] as const){
    await expect(setup.getByRole("link",{name,exact:true})).toHaveAttribute("href",href);
  }
  const nodeDownloads="https://nodejs.org/en/download";
  await expect(setup.getByRole("listitem").filter({hasText:"NVM + Node.js"}).getByRole("link",{name:"Node.js downloads",exact:true})).toHaveAttribute("href",nodeDownloads);
  await expect(setup.getByRole("listitem").filter({hasText:/^JavaScript \/ PM2/}).getByRole("link",{name:"Node.js downloads",exact:true})).toHaveAttribute("href",nodeDownloads);
  await expect(setup.getByRole("button",{name:/^Source for /})).toHaveCount(0);
  await page.mouse.move(0,0);
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
  await setup.getByRole("heading",{name:"Planned installation sources",exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("quick-setup-review-sources-desktop.png")});
  await page.setViewportSize({width:430,height:900});
  await setup.getByRole("heading",{name:"Planned installation sources",exact:true}).scrollIntoViewIfNeeded();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("quick-setup-review-sources-narrow.png")});
  await page.setViewportSize({width:1366,height:900});

  await page.clock.fastForward(300);
  const stored=await page.evaluate(k=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")[k]),draftKey);
  expect(stored.stack).toMatchObject({choice:"javascript"});
  expect(stored.runtimes.slice().sort()).toEqual(["bun","go","nvm-node","python","uv"]);

  await page.reload();
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const reloaded=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(reloaded.getByRole("button",{name:"Step 8: Review and finish",exact:true})).toHaveAttribute("aria-current","step");
  await expect(reloaded.getByRole("link",{name:"Go installation",exact:true})).toBeVisible();
  await reloaded.getByRole("button",{name:"Step 6: Runtimes",exact:true}).click();
  await expect(reloaded.getByRole("checkbox",{name:"Bun",exact:true})).toBeChecked();
  await expect(reloaded.getByRole("checkbox",{name:"uv",exact:true})).toBeChecked();
  await expect(reloaded.getByRole("checkbox",{name:"Python",exact:true})).toBeChecked();
  await expect(reloaded.getByRole("checkbox",{name:"Go",exact:true})).toBeChecked();
  await expect(reloaded.getByRole("checkbox",{name:/NVM \+ Node\.js/})).toBeChecked();
  await expect(reloaded.getByRole("checkbox",{name:/NVM \+ Node\.js/})).toBeDisabled();
});

test("tool sidebar expands to 256px, collapses to a 56px icon rail, and persists without restarting sessions", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true });
  const gap = nav.locator('[data-slot="sidebar-gap"]').first();
  const header = page.getByRole("tabpanel").getByRole("banner");
  const monitorStarts = () => page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_monitor_start").length);
  const terminalOpens = () => page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_terminal_open").length);
  const initialStarts = await monitorStarts();
  await expect.poll(async () => (await gap.boundingBox())?.width).toBeCloseTo(256, 0);
  const headerBox = await header.boundingBox();
  expect(headerBox).not.toBeNull();
  // Rows must not touch: the shared menu keeps a 4px vertical gap and the
  // callers must not collapse it with a gap override.
  const menu = nav.locator('[data-slot="sidebar-menu"]').first();
  await expect(menu).toBeVisible();
  expect(await menu.evaluate((element) => getComputedStyle(element).rowGap)).toBe("4px");
  const overviewRow = nav.getByRole("button", { name: "Overview", exact: true });
  const quickSetupRow = nav.getByRole("button", { name: "Quick Setup", exact: true });
  const overviewRowBox = await overviewRow.boundingBox();
  const quickSetupRowBox = await quickSetupRow.boundingBox();
  expect(overviewRowBox).not.toBeNull();
  expect(quickSetupRowBox).not.toBeNull();
  expect(quickSetupRowBox!.y - (overviewRowBox!.y + overviewRowBox!.height)).toBeGreaterThanOrEqual(3);

  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  await page.getByRole("button", { name: "New shell", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await nav.getByRole("button", { name: "Overview", exact: true }).click();
  const initialOpens = await terminalOpens();

  const trigger = page.getByRole("button", { name: "Toggle tool sidebar", exact: true });
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await trigger.click();
  await expect(nav.locator('[data-slot="sidebar"]').first()).toHaveAttribute("data-state", "collapsed");
  await expect.poll(async () => (await gap.boundingBox())?.width).toBeCloseTo(56, 0);
  const overview = nav.getByRole("button", { name: "Overview", exact: true });
  await expect(overview).toHaveAccessibleName("Overview");
  await expect(overview.getByText("Overview", { exact: true })).toHaveCSS("opacity", "0");
  await overview.hover();
  await expect(page.getByRole("tooltip")).toContainText("Overview");
  const collapsedHeaderBox = await header.boundingBox();
  expect(collapsedHeaderBox!.x).toBeCloseTo(headerBox!.x, 0);
  expect(collapsedHeaderBox!.y).toBeCloseTo(headerBox!.y, 0);
  expect(collapsedHeaderBox!.width).toBeCloseTo(headerBox!.width, 0);
  expect(await monitorStarts()).toBe(initialStarts);
  expect(await terminalOpens()).toBe(initialOpens);

  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  expect(await terminalOpens()).toBe(initialOpens);
  expect(await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_stream_close").length)).toBe(0);

  await page.clock.fastForward(300);
  await expect.poll(() => page.evaluate(() => {
    const documents = JSON.parse(localStorage.getItem("__fixture_documents") ?? "{}");
    const raw = documents["vps-pilot:sample-workspace:v1"];
    return raw ? JSON.parse(raw).sidebarCollapsed : null;
  })).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("sidebar-collapsed.png") });

  await page.reload();
  const restored = page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true });
  await expect(restored.locator('[data-slot="sidebar"]').first()).toHaveAttribute("data-state", "collapsed");
  await expect.poll(async () => (await restored.locator('[data-slot="sidebar-gap"]').first().boundingBox())?.width).toBeCloseTo(56, 0);
});

test("Ctrl+B does not toggle the sidebar or steal terminal input", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true });
  const trigger = page.getByRole("button", { name: "Toggle tool sidebar", exact: true });
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  await page.getByRole("button", { name: "New shell", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await page.locator(".xterm-helper-textarea").first().focus();
  const inputs = () => page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_terminal_input").length);
  const before = await inputs();
  await page.keyboard.press("Control+b");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(nav.locator('[data-slot="sidebar"]').first()).toHaveAttribute("data-state", "expanded");
  expect(await inputs()).toBeGreaterThanOrEqual(before);
});

test("mobile tool navigation is a scoped disclosure below the tabs and stats header", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 430, height: 900 });
  const trigger = page.getByRole("button", { name: "Toggle tool sidebar", exact: true });
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true });
  const header = page.getByRole("tabpanel").getByRole("banner");
  const tabs = page.getByRole("tablist", { name: "VPS workspaces" });
  const headerBox = await header.boundingBox();
  const tabsBox = await tabs.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(tabsBox).not.toBeNull();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(nav.getByRole("button", { name: "Terminal", exact: true })).toHaveCount(0);

  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("button", { name: "Terminal", exact: true })).toBeVisible();
  await expect(nav.getByTestId("app-version")).toContainText("v0.2.2");
  const quickSetup = nav.getByRole("button", { name: "Quick Setup", exact: true }).getByText("Quick Setup", { exact: true });
  await expect(quickSetup).toBeVisible();
  expect(await quickSetup.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  const openHeaderBox = await header.boundingBox();
  const openTabsBox = await tabs.boundingBox();
  expect(openHeaderBox!.y).toBeCloseTo(headerBox!.y, 0);
  expect(openHeaderBox!.width).toBeCloseTo(headerBox!.width, 0);
  expect(openTabsBox!.y).toBeCloseTo(tabsBox!.y, 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("sidebar-mobile-disclosure.png") });

  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "New shell", exact: true })).toBeVisible();
});

test("sidebar footer shows the runtime app version and a compact current-to-new update action", async ({ page }, testInfo) => {
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true });
  const updateChecks = () => page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "plugin:updater|check").length);
  expect(await updateChecks()).toBe(0);
  const version = nav.getByTestId("app-version");
  await expect(version).toHaveAttribute("data-version", "0.2.2");
  await expect(version).toContainText("v0.2.2");

  await page.evaluate(() => { (window as any).__updateVersion = "0.2.3"; });
  await page.clock.fastForward(4500);
  expect(await updateChecks()).toBe(1);
  const notice = nav.getByRole("button", { name: /Update available/ });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-current-version", "0.2.2");
  await expect(notice).toHaveAttribute("data-available-version", "0.2.3");
  await expect(notice).toContainText("v0.2.2 → v0.2.3");

  const trigger = page.getByRole("button", { name: "Toggle tool sidebar", exact: true });
  await trigger.click();
  const collapsedNotice = nav.getByRole("button", { name: /Update available/ });
  await expect(collapsedNotice).toBeVisible();
  await expect(nav.getByTestId("app-version")).toHaveAttribute("data-version", "0.2.2");
  await collapsedNotice.hover();
  await expect(page.getByRole("tooltip")).toContainText("v0.2.2 → v0.2.3");
  expect(await updateChecks()).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("sidebar-collapsed-update.png") });

  await trigger.click();
  await notice.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("v0.2.2 → v0.2.3");
  await dialog.getByRole("button", { name: "Update", exact: true }).click();
  await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  await expect(page.getByRole("button", { name: "Restart VPS Pilot" })).toBeVisible();
  await page.getByRole("button", { name: "Restart later" }).click();
  const restart = nav.getByRole("button", { name: /Restart required/ });
  await expect(restart).toHaveAttribute("data-update-status", "restartRequired");
  await expect(restart).toHaveAttribute("data-current-version", "0.2.2");
  await expect(restart).toHaveAttribute("data-available-version", "0.2.3");
  expect(await updateChecks()).toBe(1);
});

async function openRootKeyAccess(page:import("@playwright/test").Page,passphrase:string){
  // Run before the app boots so the fixture root profile and its tab exist on
  // the next load, without racing the app's own workspace persistence.
  // The fixture profile list is built by the existing init script, which reads
  // this persisted flag; set it before reload, and override only the open tab.
  await page.evaluate(()=>localStorage.setItem("__fixture_root_profile","1"));
  await page.addInitScript(()=>{
    const key="vps-pilot:sample-workspace:v1";
    const value=JSON.stringify({version:1,page:"server",openServerIds:["remote:44444444-4444-4444-8444-444444444444"],activeServerId:"remote:44444444-4444-4444-8444-444444444444",servers:{}});
    const docs=JSON.parse(localStorage.getItem("__fixture_documents")??"{}");
    docs[key]=value;
    localStorage.setItem("__fixture_documents",JSON.stringify(docs));
    localStorage.setItem(key,value);
  });
  await page.reload();
  const nav=page.getByRole("navigation",{name:"Root Fixture tools"});
  await nav.getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await setup.getByRole("button",{name:/Generate a new key/}).click();
  await setup.getByLabel("Passphrase (optional)",{exact:true}).fill(passphrase);
  await setup.getByLabel("Confirm passphrase (optional)",{exact:true}).fill(passphrase);
  await setup.getByRole("button",{name:"Create encrypted key",exact:true}).click();
  await expect(setup.getByRole("group",{name:"Selected local key"})).toBeVisible();
  const admin=setup.getByRole("region",{name:"Administrator access",exact:true});
  await expect(admin).toBeVisible();
  const access=setup.getByRole("region",{name:"Key login access",exact:true});
  return {setup,admin,access};
}

test("staged administrator access creates the target, installs the key, verifies sudo and promotes live",async({page},testInfo)=>{
  const passphrase="admin fixture passphrase";
  const {setup,admin,access}=await openRootKeyAccess(page,passphrase);
  const sudo="fixture-sudo-password-not-saved";
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd.startsWith("ssh_setup_admin_")))).toHaveLength(0);
  await expect(setup.getByRole("region",{name:"Access setup progress",exact:true})).toHaveCount(0);
  await admin.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("administrator-guided-desktop.png"),animations:"disabled"});
  // Before the account is applied only the current action is available.
  await expect(admin.getByRole("button",{name:"Create administrator",exact:true})).toBeEnabled();
  await expect(access.getByRole("button",{name:"Install key for deploy",exact:true})).toHaveCount(0);

  // New/existing choice is enforced: the review request carries the mode, and an
  // account is never silently adopted under "new".
  await admin.getByRole("button",{name:"Create administrator",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review new administrator",exact:true});
  await expect(review).toContainText("Create new account");
  await expect(review).toContainText("/home/deploy");
  await expect(review.getByRole("button",{name:"Create deploy",exact:true})).toBeDisabled();
  await review.getByLabel("New administrator sudo password").fill(sudo);
  await page.setViewportSize({width:360,height:800});
  const reviewNarrow=await review.boundingBox();
  expect(reviewNarrow).not.toBeNull();
  expect(reviewNarrow!.x).toBeGreaterThanOrEqual(0);
  expect(reviewNarrow!.x+reviewNarrow!.width).toBeLessThanOrEqual(360);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("administrator-review-360.png"),animations:"disabled"});
  await page.setViewportSize({width:430,height:900});
  const review430=await review.boundingBox();
  expect(review430).not.toBeNull();
  expect(review430!.x+review430!.width).toBeLessThanOrEqual(430);
  await page.setViewportSize({width:1366,height:900});
  await review.getByRole("button",{name:"Create deploy",exact:true}).click();
  await expect(admin.getByRole("status",{name:"Administrator status"})).toHaveText("Account ready · public key not yet installed");
  await expect(admin.getByRole("button",{name:"Verify administrator access",exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__adminMeta.reviewedModes)).toEqual(["new"]);
  expect(await page.evaluate(()=>(window as any).__adminMeta.applies)).toBe(1);

  // Public-key installation must target the planned administrator, never the
  // connected root account.
  await access.getByRole("button",{name:"Install key for deploy",exact:true}).click();
  const install=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await expect(install).toContainText("Planned administrator");
  await install.getByRole("button",{name:"Install key for deploy",exact:true}).click();
  await expect(access.getByRole("status",{name:"Key installation result"})).toContainText("deploy@alpha.invalid");
  await expect(admin.getByRole("button",{name:"Verify administrator access",exact:true})).toBeVisible();
  await expect(access.getByRole("button",{name:"Install key for deploy",exact:true})).toHaveCount(0);

  await page.evaluate(()=>{(window as any).__adminVerifyFailure=true;});
  await admin.getByRole("button",{name:"Verify administrator access",exact:true}).click();
  const verify=page.getByRole("dialog",{name:"Verify administrator access",exact:true});
  const verifyPre=verify.locator("pre");
  await expect(verifyPre).toBeVisible();
  await page.setViewportSize({width:360,height:800});
  const verify360=await verify.boundingBox();
  const pre360=await verifyPre.boundingBox();
  expect(verify360).not.toBeNull();
  expect(pre360).not.toBeNull();
  expect(verify360!.x).toBeGreaterThanOrEqual(0);
  expect(verify360!.x+verify360!.width).toBeLessThanOrEqual(360);
  expect(pre360!.x).toBeGreaterThanOrEqual(verify360!.x);
  expect(pre360!.x+pre360!.width).toBeLessThanOrEqual(verify360!.x+verify360!.width+1);
  expect(await verifyPre.evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("administrator-verify-360.png"),animations:"disabled"});
  await page.setViewportSize({width:430,height:900});
  const verify430=await verify.boundingBox();
  expect(verify430).not.toBeNull();
  expect(verify430!.x+verify430!.width).toBeLessThanOrEqual(430);
  await page.setViewportSize({width:1366,height:900});
  await verify.getByLabel("deploy sudo password").fill(sudo);
  await verify.getByRole("button",{name:"Verify key login and sudo",exact:true}).click();
  await expect(verify.getByRole("alert")).toContainText("administrator access was not verified");
  expect(await page.evaluate(()=>(window as any).__adminMeta.promotions)).toBe(0);

  await page.evaluate(()=>{(window as any).__adminVerifyFailure=false;});
  await verify.getByRole("button",{name:"Verify key login and sudo",exact:true}).click();
  await expect(admin.getByRole("status",{name:"Administrator status"})).toHaveText("Administrator key login and sudo verified");
  expect(await page.evaluate(()=>(window as any).__adminMeta.verifies)).toBeGreaterThan(0);

  await admin.getByRole("button",{name:"Switch to deploy",exact:true}).click();
  await expect(page.getByRole("tab",{name:/Fixture Alpha \(administrator\)/})).toHaveAttribute("aria-selected","true");
  await expect(page.getByRole("heading",{name:"SSH & firewall",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__adminMeta.promotions)).toBe(1);
  // The promoted profile opens as a separate tab; the root tab is retained.
  await expect(page.getByRole("tab",{name:/Fixture Alpha \(administrator\)/})).toBeVisible();
  await expect(page.getByRole("tab",{name:/Root Fixture/})).toBeVisible();
  // Secrets never reach storage, IPC log, or persisted progress.
  expect(await page.evaluate(secret=>JSON.stringify(localStorage).includes(secret),sudo)).toBe(false);
  expect(await page.evaluate(secret=>JSON.stringify((window as any).__calls).includes(secret),sudo)).toBe(false);
  expect(await page.evaluate(secret=>JSON.stringify(localStorage).includes(secret),passphrase)).toBe(false);
});

test("staged administrator promotion failure keeps the verified connection and never auto-retries",async({page})=>{
  const passphrase="admin promote failure passphrase";
  const {admin,access}=await openRootKeyAccess(page,passphrase);
  await admin.getByRole("button",{name:"Create administrator",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review new administrator",exact:true});
  await review.getByLabel("New administrator sudo password").fill("fixture-sudo-one");
  await review.getByRole("button",{name:"Create deploy",exact:true}).click();
  await expect(admin.getByRole("status",{name:"Administrator status"})).toHaveText("Account ready · public key not yet installed");
  await access.getByRole("button",{name:"Install key for deploy",exact:true}).click();
  const install=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await install.getByRole("button",{name:"Install key for deploy",exact:true}).click();
  await admin.getByRole("button",{name:"Verify administrator access",exact:true}).click();
  const verify=page.getByRole("dialog",{name:"Verify administrator access",exact:true});
  await verify.getByLabel("deploy sudo password").fill("fixture-sudo-two");
  await verify.getByRole("button",{name:"Verify key login and sudo",exact:true}).click();
  await expect(admin.getByRole("status",{name:"Administrator status"})).toHaveText("Administrator key login and sudo verified");

  await page.evaluate(()=>{(window as any).__adminPromoteFailure=true;});
  await admin.getByRole("button",{name:"Switch to deploy",exact:true}).click();
  await expect(admin.getByRole("alert")).toContainText("connection was kept");
  expect(await page.evaluate(()=>(window as any).__adminMeta.promotions)).toBe(0);
  await expect(page.getByRole("tab",{name:/Fixture Alpha \(administrator\)/})).toHaveCount(0);

  await page.evaluate(()=>{(window as any).__adminPromoteFailure=false;});
  await admin.getByRole("button",{name:"Switch to deploy",exact:true}).click();
  await expect(page.getByRole("tab",{name:/Fixture Alpha \(administrator\)/})).toHaveAttribute("aria-selected","true");
});

test("staged administrator progress persists without claiming a live proof after reload",async({page})=>{
  const passphrase="admin progress fixture";
  const {admin,access}=await openRootKeyAccess(page,passphrase);
  await admin.getByRole("button",{name:"Create administrator",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review new administrator",exact:true});
  await review.getByLabel("New administrator sudo password").fill("fixture-sudo-progress");
  await review.getByRole("button",{name:"Create deploy",exact:true}).click();
  await expect(admin.getByRole("status",{name:"Administrator status"})).toHaveText("Account ready · public key not yet installed");
  await access.getByRole("button",{name:"Install key for deploy",exact:true}).click();
  const install=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await install.getByRole("button",{name:"Install key for deploy",exact:true}).click();
  await admin.getByRole("button",{name:"Verify administrator access",exact:true}).click();
  const verify=page.getByRole("dialog",{name:"Verify administrator access",exact:true});
  await verify.getByLabel("deploy sudo password").fill("fixture-sudo-progress-2");
  await verify.getByRole("button",{name:"Verify key login and sudo",exact:true}).click();
  await expect(admin.getByRole("status",{name:"Administrator status"})).toHaveText("Administrator key login and sudo verified");
  const saved=await page.evaluate(()=>Object.entries(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")).filter(([key])=>key.startsWith("vps-pilot:setup-access:v1:")).map(([,value])=>String(value)));
  expect(saved.join("")).toContain("accessVerified");
  expect(saved.join("")).not.toContain("proof");

  await page.reload();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await page.getByRole("navigation",{name:"Root Fixture tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const reloaded=page.getByRole("region",{name:"Quick Setup",exact:true});
  await expect(reloaded).toBeVisible();
  const accessAfter=reloaded.getByRole("region",{name:"Key login access",exact:true});
  await expect(accessAfter.getByRole("button",{name:"Test key on current connection",exact:true})).toHaveCount(0);
  await expect(reloaded.getByRole("button",{name:"Verify administrator access",exact:true})).toBeVisible();
  // Non-secret progress is restored, but a live proof is never claimed.
  expect(await page.evaluate(()=>document.body.innerText.includes("Administrator key login and sudo verified"))).toBe(false);
});


test("guided access keeps completed steps on navigation, accepts installed keys and expires live proof",async({page})=>{
  const passphrase="existing administrator fixture";
  const {setup}=await openRootKeyAccess(page,passphrase);
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await setup.getByRole("button",{name:/Use an existing administrator/}).click();
  await setup.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  const admin=setup.getByRole("region",{name:"Administrator access",exact:true});
  await admin.getByRole("button",{name:"Adopt administrator",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Review adopting administrator",exact:true});
  await review.getByRole("button",{name:"Adopt deploy",exact:true}).click();
  const access=setup.getByRole("region",{name:"Key login access",exact:true});
  await page.evaluate(()=>{(window as any).__installAlreadyPresent=true;});
  await access.getByRole("button",{name:"Install key for deploy",exact:true}).click();
  const install=page.getByRole("dialog",{name:"Review public key installation",exact:true});
  await expect(install).toContainText("No duplicate key will be added");
  await install.getByRole("button",{name:"Close",exact:true}).first().click();
  await expect(admin.getByRole("button",{name:"Verify administrator access",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_setup_key_install_apply"))).toHaveLength(0);
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  await page.getByRole("tab",{name:/Root Fixture/}).click();
  await expect(admin.getByRole("button",{name:"Adopt administrator",exact:true})).toHaveCount(0);
  await expect(admin.getByRole("button",{name:"Verify administrator access",exact:true})).toBeVisible();
  await page.evaluate(()=>{(window as any).__adminProofExpiryMs=6000;});
  await admin.getByRole("button",{name:"Verify administrator access",exact:true}).click();
  const verify=page.getByRole("dialog",{name:"Verify administrator access",exact:true});
  await verify.getByLabel("deploy sudo password").fill("fixture-sudo-password");
  await verify.getByLabel("Key passphrase",{exact:true}).fill(passphrase);
  await verify.getByRole("button",{name:"Verify key login and sudo",exact:true}).click();
  await page.clock.fastForward(6500);
  await expect(admin.getByRole("button",{name:"Switch to deploy",exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__adminMeta.promotions)).toBe(0);
});


for (const engine of ["PostgreSQL", "MySQL", "MariaDB", "MongoDB"]) {
  test(`Docker databases list and download reviewed ${engine} backup without storing credentials`, async ({page}, testInfo) => {
    await page.getByRole("navigation", {name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
    await page.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Databases",exact:true}).click();
    const databases=page.getByRole("region",{name:"Docker databases",exact:true});
    await databases.getByRole("combobox",{name:"Container",exact:true}).click();
    await page.getByRole("option",{name:/web · nginx/}).click();
    await databases.getByRole("combobox",{name:"Database engine",exact:true}).click();
    await page.getByRole("option",{name:engine,exact:true}).click();
    await databases.getByLabel("Database password",{exact:true}).fill("db-fixture-private-password");
    await databases.getByRole("button",{name:"List databases",exact:true}).click();
    await expect(databases).toContainText("2 databases found");
    await databases.getByRole("combobox",{name:"Database to back up",exact:true}).click();
    await page.getByRole("option",{name:"app",exact:true}).click();
    await databases.getByRole("button",{name:"Review backup download",exact:true}).click();
    const dialog=page.getByRole("dialog",{name:"Download database backup",exact:true});
    await expect(dialog).toContainText("Fixture Alpha · web · app");
    await expect(dialog).not.toContainText("db-fixture-private-password");
    await page.setViewportSize({width:360,height:780});
    expect(await dialog.evaluate(el=>el.scrollWidth <= el.clientWidth+1)).toBe(true);
    if(engine==="PostgreSQL") await page.screenshot({path:testInfo.outputPath("database-backup-review-360.png"),animations:"disabled"});
    await dialog.getByRole("button",{name:"Choose destination and download",exact:true}).click();
    await expect(databases).toContainText("Backup downloaded");
    await expect(databases).toContainText("/fixture/backups/app.dump");
    const storage=await page.evaluate(()=>JSON.stringify({...localStorage}));
    expect(storage).not.toContain("db-fixture-private-password");
    expect(await page.evaluate(()=>(window as any).__databaseBackupSelection.database)).toBe("app");
    await page.setViewportSize({width:1366,height:900});
    await page.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Containers",exact:true}).click();
    await page.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Databases",exact:true}).click();
    await expect(databases.getByLabel("Database password",{exact:true})).toHaveValue("");
  });
}

test("Docker database failures do not auto retry and cancellation does not report success",async({page})=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
  await page.getByRole("navigation",{name:"Docker sections"}).getByRole("button",{name:"Databases",exact:true}).click();
  const databases=page.getByRole("region",{name:"Docker databases",exact:true});
  await databases.getByRole("combobox",{name:"Container",exact:true}).click();
  await page.getByRole("option",{name:/web · nginx/}).click();
  await page.evaluate(()=>{(window as any).__databaseListFailure=true;});
  await databases.getByRole("button",{name:"List databases",exact:true}).click();
  await expect(databases.getByRole("alert")).toContainText("Cannot list databases");
  await page.clock.fastForward(5000);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_database_list").length)).toBe(1);
  await page.evaluate(()=>{(window as any).__databaseListFailure=false;(window as any).__holdDatabaseBackup=true;});
  await databases.getByRole("button",{name:"List databases",exact:true}).click();
  await databases.getByRole("combobox",{name:"Database to back up",exact:true}).click();
  await page.getByRole("option",{name:"app",exact:true}).click();
  await databases.getByRole("button",{name:"Review backup download",exact:true}).click();
  await page.getByRole("dialog",{name:"Download database backup",exact:true}).getByRole("button",{name:"Choose destination and download",exact:true}).click();
  await databases.getByRole("button",{name:"Cancel operation",exact:true}).click();
  await expect(databases.getByRole("alert")).toContainText("canceled");
  await expect(databases).not.toContainText("Backup downloaded");
});

test("six-step setup merges account actions, removes inspection clutter and applies selected tools",async({page},testInfo)=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  const steps=setup.getByRole("navigation",{name:"Quick Setup steps",exact:true});
  await expect(steps.getByRole("button")).toHaveCount(6);
  await expect(setup.getByRole("button",{name:"Open server inspection",exact:true})).toHaveCount(0);
  await expect(setup.getByRole("region",{name:"Step actions",exact:true})).toHaveCount(0);
  await steps.getByRole("button",{name:"Step 2: Administrator & SSH key",exact:true}).click();
  await expect(setup.getByLabel("Administrator username",{exact:true})).toBeVisible();
  await expect(setup.getByRole("group",{name:"SSH key strategy",exact:true})).toBeVisible();
  await steps.getByRole("button",{name:"Step 5: Developer tools",exact:true}).click();
  await setup.getByRole("checkbox",{name:"Git",exact:true}).uncheck();
  await setup.getByRole("checkbox",{name:"jq",exact:true}).check();
  await setup.getByRole("button",{name:"Check installed",exact:true}).click();
  await expect(setup.getByRole("checkbox",{name:"Git",exact:true}).locator("..")).toContainText("Installed");
  await setup.getByRole("button",{name:"Install selected",exact:true}).click();
  const approval=page.getByRole("dialog",{name:"Install selected packages",exact:true});
  await approval.getByLabel("Sudo password",{exact:true}).fill("fixture-only-sudo");
  await page.setViewportSize({width:360,height:780});
  expect(await approval.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("setup-apply-mobile.png"),animations:"disabled"});
  await approval.getByRole("button",{name:"Apply",exact:true}).click();
  await expect(setup.getByRole("checkbox",{name:"jq",exact:true}).locator("..")).toContainText("Installed");
  expect(await page.evaluate(()=>JSON.stringify({...localStorage}))).not.toContain("fixture-only-sudo");
});

test("six-step setup firewall shows current values and applies only through approval",async({page})=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 3: SSH & firewall",exact:true}).click();
  const security=setup.getByRole("region",{name:"Current SSH and firewall status",exact:true});
  await expect(security).toContainText("Connected SSH port");
  await expect(security.getByRole("button",{name:"Apply changes",exact:true})).toBeDisabled();
  await security.getByRole("button",{name:"Refresh status",exact:true}).click();
  const approval=page.getByRole("dialog",{name:"Read current settings",exact:true});
  await approval.getByLabel("Sudo password",{exact:true}).fill("fixture-sudo");
  await approval.getByRole("button",{name:"Read status",exact:true}).click();
  await expect(security).toContainText("Enabled");
  await expect(security).toContainText("22/tcp ALLOW IN Anywhere");
});


test("six-step setup retries only failed items and keeps results across steps",async({page})=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 5: Developer tools",exact:true}).click();
  await setup.getByRole("checkbox",{name:"jq",exact:true}).check();
  await setup.getByRole("button",{name:"Check installed",exact:true}).click();
  await page.evaluate(()=>{(window as any).__setupPackageFail=true;});
  await setup.getByRole("button",{name:"Install selected",exact:true}).click();
  let approval=page.getByRole("dialog",{name:"Install selected packages",exact:true});
  await approval.getByRole("button",{name:"Apply",exact:true}).click();
  await expect(setup.getByRole("checkbox",{name:"jq",exact:true}).locator("..")).toContainText("Package lock unavailable");
  await setup.getByRole("button",{name:"Step 6: Runtimes",exact:true}).click();
  await setup.getByRole("button",{name:"Step 5: Developer tools",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Retry failed",exact:true})).toBeEnabled();
  await page.evaluate(()=>{(window as any).__setupPackageFail=false;});
  await setup.getByRole("button",{name:"Retry failed",exact:true}).click();
  approval=page.getByRole("dialog",{name:"Install selected packages",exact:true});
  await expect(approval).toContainText("jq");
  await expect(approval).not.toContainText("Unzip");
  await approval.getByRole("button",{name:"Apply",exact:true}).click();
  await expect(setup.getByRole("checkbox",{name:"jq",exact:true}).locator("..")).toContainText("Installed");
  expect(await page.evaluate(()=>(window as any).__setupInstallSelections[1])).toEqual(["jq"]);
  await setup.getByRole("button",{name:"Step 6: Runtimes",exact:true}).click();
  await setup.getByRole("button",{name:"Finish",exact:true}).click();
  const summary=page.getByRole("region",{name:"Quick Setup completion",exact:true});
  await expect(summary).toContainText("Developer tools · 4/4 installed");
  await expect(summary.getByRole("button",{name:"Continue",exact:true})).toHaveCount(1);
  await summary.getByRole("button",{name:"Continue",exact:true}).click();
  await expect(setup.getByRole("heading",{name:"SSH & firewall",exact:true})).toBeVisible();
});

test("six-step setup shows per-item progress without losing it on navigation",async({page},testInfo)=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Quick Setup",exact:true}).click();
  const setup=page.getByRole("region",{name:"Quick Setup",exact:true});
  await setup.getByRole("button",{name:"Step 5: Developer tools",exact:true}).click();
  await setup.getByRole("button",{name:"Check installed",exact:true}).click();
  await page.evaluate(()=>{(window as any).__setupPackageHold=true;});
  await setup.getByRole("button",{name:"Install selected",exact:true}).click();
  await page.getByRole("dialog",{name:"Install selected packages",exact:true}).getByRole("button",{name:"Apply",exact:true}).click();
  await expect(setup.getByRole("checkbox",{name:"curl",exact:true}).locator("..")).toContainText("Installing…");
  await setup.getByRole("button",{name:"Step 6: Runtimes",exact:true}).click();
  await expect(setup.getByRole("button",{name:"Finish",exact:true})).toBeDisabled();
  await setup.getByRole("button",{name:"Step 5: Developer tools",exact:true}).click();
  await expect(setup.getByRole("checkbox",{name:"curl",exact:true}).locator("..")).toContainText("Installing…");
  await page.evaluate(()=>{(window as any).__releaseSetupInstall();});
  await expect(setup.getByRole("checkbox",{name:"curl",exact:true}).locator("..")).toContainText("Installed");
  await page.setViewportSize({width:360,height:780});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("compact-tools-360.png"),animations:"disabled"});
});


test("six-step setup approves each SSH sudo command and retries only the local connection save",async({page})=>{
  const setup=await openQuickSetupStep3(page,"generate");
  await setup.getByRole("button",{name:"Create key without passphrase",exact:true}).click();
  await expect(setup.getByRole("group",{name:"Selected local key",exact:true})).toBeVisible();
  await setup.getByRole("button",{name:"Step 3: SSH & firewall",exact:true}).click();
  const security=setup.getByRole("region",{name:"Current SSH and firewall status",exact:true});
  await security.getByRole("button",{name:"Refresh status",exact:true}).click();
  await page.getByRole("dialog",{name:"Read current settings",exact:true}).getByRole("button",{name:"Read status",exact:true}).click();
  await security.getByRole("checkbox",{name:/Provider console is available/}).check();
  await security.getByRole("button",{name:"Apply changes",exact:true}).click();
  await page.evaluate(()=>{(window as any).__securitySaveFailure=true;});
  const apply=page.getByRole("dialog");
  await apply.getByLabel("Sudo password",{exact:true}).fill("fixture-only-security-sudo");
  for(let index=0;index<3;index++){
    expect(await page.evaluate(()=>(window as any).__securityApplies??0)).toBe(0);
    await apply.getByRole("button",{name:"Approve command",exact:true}).click();
  }
  await apply.getByRole("button",{name:"Apply",exact:true}).click();
  await expect(security.getByRole("alert")).toContainText("Verified connection retained");
  await expect(security.getByRole("button",{name:"Retry saving connection",exact:true})).toBeEnabled();
  expect(await page.evaluate(()=>(window as any).__securityApplies)).toBe(1);
  expect(await page.evaluate(()=>JSON.stringify({...localStorage}))).not.toContain("fixture-only-security-sudo");
  await page.evaluate(()=>{(window as any).__securitySaveFailure=false;});
  await security.getByRole("button",{name:"Retry saving connection",exact:true}).click();
  await expect(page.getByRole("tab",{name:/Fixture Alpha \(SSH 52022\)/})).toHaveAttribute("aria-selected","true");
  expect(await page.evaluate(()=>(window as any).__securityApplies)).toBe(1);
  await expect(page.getByRole("tab",{name:/^Fixture Alpha ·/})).toBeVisible();
});


test("PM2 edits a saved shared workflow, binds two servers and continues other projects after failure",async({page})=>{
 await page.evaluate(()=>localStorage.setItem("__pm2Workflows",JSON.stringify({version:1,apps:[{id:"saved-website",name:"Website",steps:[{id:"pull",text:"git pull --ff-only",enabled:true}],targets:[]}]})));
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();
 const manager=page.getByRole("region",{name:"PM2",exact:true});
 await manager.getByRole("button",{name:"Refresh",exact:true}).click();
 await expect(manager.getByRole("cell",{name:"online",exact:true})).toBeVisible();
 await manager.getByRole("button",{name:"Actions for web",exact:true}).click();await page.getByRole("menuitem",{name:"Logs",exact:true}).click();await expect(manager).toContainText("fixture log entry");
 const deployments=manager.getByRole("region",{name:"Deployments",exact:true});
 await deployments.getByRole("button",{name:"Edit",exact:true}).click();
 await deployments.getByRole("textbox",{name:"App name",exact:true}).fill("Website");
 for(const server of ["Fixture Alpha","Fixture Beta"]){await deployments.getByRole("button",{name:server,exact:true}).click();await deployments.getByRole("button",{name:"web · 0",exact:true}).click();}
 await deployments.getByRole("button",{name:"Save workflow",exact:true}).click();
 await expect(deployments.getByText("Website",{exact:true})).toBeVisible();
 for(const checkbox of await deployments.getByRole("checkbox").all())await checkbox.check();
 await page.evaluate(()=>{(window as any).__pm2Fail=true;});
 await deployments.getByRole("button",{name:"Deploy selected",exact:true}).click();
 const review=page.getByRole("dialog",{name:"Deploy selected",exact:true});await expect(review).toContainText("git pull --ff-only");await review.getByRole("button",{name:"Deploy",exact:true}).click();
 await expect(deployments).toContainText("Fixture build failed");
 await expect(deployments).toContainText("Succeeded");
 expect(await page.evaluate(()=>(window as any).__pm2Applied.length)).toBe(2);
 await deployments.getByRole("button",{name:"Retry full workflow",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__pm2Applied.length)).toBe(3);
 await page.reload();await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();
 await expect(page.getByRole("region",{name:"Deployments",exact:true})).toContainText("Website");
});

test("PM2 restart requires approval and workflow edit failures retain the draft",async({page},testInfo)=>{
 await page.evaluate(()=>localStorage.setItem("__pm2Workflows",JSON.stringify({version:1,apps:[{id:"saved-website",name:"Website",steps:[{id:"pull",text:"git pull --ff-only",enabled:true}],targets:[]}]})));
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();
 const manager=page.getByRole("region",{name:"PM2",exact:true});await manager.getByRole("button",{name:"Refresh",exact:true}).click();
 await manager.getByRole("button",{name:"Actions for web",exact:true}).click();await page.getByRole("menuitem",{name:"Restart",exact:true}).click();
 const review=page.getByRole("dialog",{name:"Restart processes",exact:true});await expect(review).toContainText("pm2 restart 0 (web)");
 expect(await page.evaluate(()=>(window as any).__pm2Applied?.length??0)).toBe(0);
 await review.getByRole("button",{name:"Restart",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__pm2Applied?.length??0)).toBe(1);
 const deployments=manager.getByRole("region",{name:"Deployments",exact:true});await deployments.getByRole("button",{name:"Edit",exact:true}).click();
 await deployments.getByRole("textbox",{name:"App name",exact:true}).fill("Unsaved website");
 await deployments.getByRole("button",{name:"Fixture Alpha",exact:true}).click();await deployments.getByRole("button",{name:"web · 0",exact:true}).click();
 await page.evaluate(()=>{(window as any).__pm2SaveFailure=true;});await deployments.getByRole("button",{name:"Save workflow",exact:true}).click();
 await expect(deployments.getByRole("alert")).toBeVisible();await expect(deployments.getByRole("textbox",{name:"App name",exact:true})).toHaveValue("Unsaved website");
 await page.evaluate(()=>{(window as any).__pm2SaveFailure=false;});await deployments.getByRole("button",{name:"Save workflow",exact:true}).click();await expect(deployments.getByRole("textbox",{name:"App name",exact:true})).toHaveCount(0);
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:testInfo.outputPath("pm2-mobile.png"),animations:"disabled"});
});


test("PM2 project command does not implicitly restart and SSH count opens details",async({page})=>{
 await page.evaluate(()=>{(window as any).__pm2Hold=true;});
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();
 const manager=page.getByRole("region",{name:"PM2",exact:true});await expect(manager.getByRole("cell",{name:"online",exact:true})).toBeVisible();
 await manager.getByRole("button",{name:"Actions for web",exact:true}).click();await page.getByRole("menuitem",{name:"git pull --ff-only",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"Run commands · 1 projects",exact:true});await expect(dialog.getByRole("checkbox",{name:"Restart after commands",exact:true})).not.toBeChecked();await dialog.getByRole("button",{name:"Run commands",exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__pm2Applied?.length??0)).toBe(1);
 const running=manager.getByRole("region",{name:"Command runs"});await expect(dialog).toHaveCount(0);await expect(running.getByRole("tab")).toContainText("Running · 1/1");await expect(running).toContainText("fixture streaming output");
 await running.getByRole("button",{name:"Collapse",exact:true}).click();await running.getByRole("button",{name:"Expand",exact:true}).click();
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Overview",exact:true}).click();await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();await expect(running).toContainText("fixture streaming output");
 await page.evaluate(()=>{(window as any).__pm2Release();});await expect(running.getByRole("tab")).toContainText("Succeeded · 1/1");
 expect(await page.evaluate(()=>(window as any).__pm2Applied[0].restart)).toBe(false);
 await expect(dialog).toHaveCount(0);
 await expect(manager.getByRole("region",{name:"Command runs"}).getByRole("tab")).toHaveCount(1);
 await page.locator('summary[aria-label="Connection details"]').filter({visible:true}).click();await expect(page.getByText("192.0.2.1:50000",{exact:true}).filter({visible:true})).toBeVisible();
 await expect(page.getByRole("region",{name:"SSH connections",exact:true})).toContainText("SSH connections · 3");
});


test("PM2 absent hides management",async({page})=>{
 await page.evaluate(()=>{(window as any).__pm2Missing=true;});await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();const manager=page.getByRole("region",{name:"PM2",exact:true});await expect(manager.getByRole("status")).toHaveText("PM2 is not installed for this account.");await expect(manager.getByRole("table")).toHaveCount(0);await expect(manager.getByRole("region",{name:"Deployments",exact:true})).toHaveCount(0);
});


test("PM2 bulk commands reorder and continue after a project failure",async({page})=>{
 await page.evaluate(()=>{(window as any).__pm2Extra=true;(window as any).__pm2Fail=true;(window as any).__pm2Detailed=true;});
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();const manager=page.getByRole("region",{name:"PM2",exact:true});await expect(manager.getByRole("cell",{name:"online",exact:true})).toHaveCount(2);
 for(const checkbox of await manager.getByRole("table").getByRole("checkbox").all())await checkbox.check();await manager.getByRole("button",{name:"Selected app actions",exact:true}).click();await page.getByRole("menuitem",{name:"Run commands",exact:true}).click();const dialog=page.getByRole("dialog",{name:"Run commands · 2 projects",exact:true});
 const first=dialog.getByRole("button",{name:"Drag command 1",exact:true});const second=dialog.getByRole("button",{name:"Drag command 2",exact:true});const a=await first.boundingBox();const b=await second.boundingBox();if(!a||!b)throw new Error("Missing drag handles");await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:12});await page.mouse.up();
 await expect(dialog.getByRole("textbox",{name:"Run command 1",exact:true})).toHaveValue("bun i");
 await dialog.getByRole("button",{name:"Run commands",exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).__pm2Applied?.length??0)).toBe(2);await expect(dialog).toHaveCount(0);const runs=manager.getByRole("region",{name:"Command runs"});await expect(runs.getByRole("tab")).toHaveCount(2);await expect(runs.getByRole("tab").filter({hasText:"Succeeded"})).toHaveCount(1);await expect(runs.getByRole("tab").filter({hasText:"Failed"})).toHaveCount(1);
 expect(await page.evaluate(()=>(window as any).__pm2Applied[1].folder)).toBe("/home/tester/api");await expect(runs.getByRole("tab").filter({hasText:"Failed"})).toContainText("Failed · 2/2");await runs.getByRole("tab").filter({hasText:"Failed"}).click();await expect(runs.getByRole("alert")).toBeVisible();await expect(runs).toContainText("fixture build diagnostic");await expect(runs).toContainText("exit 1");await runs.getByRole("button",{name:"Retry project",exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).__pm2Applied.length)).toBe(3);await expect(runs.getByRole("tab")).toHaveCount(3);
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Overview",exact:true}).click();await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();await expect(runs.getByRole("tab")).toHaveCount(3);
});


test("Proxy workspace detects system and Docker instances and reviews config changes",async({page},testInfo)=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Proxy",exact:true}).click();const proxy=page.getByRole("region",{name:"Proxy managers",exact:true});
 let approval=page.getByRole("dialog");await expect(approval).toHaveCount(0);
 await expect(proxy.getByRole("article")).toHaveCount(3);const caddy=proxy.getByRole("article",{name:"caddy caddy.service"});const nginx=proxy.getByRole("article",{name:"nginx web-proxy"});await expect(nginx).toContainText("Compose · fixture / proxy");
 await caddy.getByRole("button",{name:"Configs",exact:true}).click();await page.getByRole("dialog").getByRole("button",{name:"Approve",exact:true}).click();const editor=proxy.getByRole("region",{name:"Proxy configurations"});await expect(editor).toBeVisible();
 await editor.getByLabel("Proxy configuration editor",{exact:true}).fill(':8080 {\n respond "changed"\n}\n');await editor.getByRole("button",{name:"Review & apply",exact:true}).click();approval=page.getByRole("dialog",{name:"Review configuration changes",exact:true});await expect(approval.getByLabel("Proxy configuration diff",{exact:true})).toContainText('changed');expect(await page.evaluate(()=>(window as any).__proxyExecuted.filter((v:string)=>v==="save").length)).toBe(0);await approval.getByRole("button",{name:"Save & apply",exact:true}).click();await expect(proxy.getByRole("status")).toContainText("Backup saved");
 await proxy.getByRole("button",{name:"Restore last backup",exact:true}).click();await page.getByRole("dialog").getByRole("button",{name:"Restore file",exact:true}).click();await expect(proxy.getByRole("status")).toContainText("Previous file restored");
 await nginx.getByRole("button",{name:"Logs",exact:true}).click();await page.getByRole("dialog").getByRole("button",{name:"Approve",exact:true}).click();await expect(proxy.getByRole("region",{name:"Proxy logs"})).toContainText("fixture proxy logs");
 await page.setViewportSize({width:430,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:testInfo.outputPath("proxy-workspace-mobile.png"),animations:"disabled"});
 expect(await page.evaluate(()=>JSON.stringify({...localStorage}))).not.toContain("fixture config secret");
});

test("Proxy workspace keeps failed drafts and clears configs on hiding",async({page})=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Proxy",exact:true}).click();const proxy=page.getByRole("region",{name:"Proxy managers"});await expect(proxy.getByRole("article")).toHaveCount(3);
 const traefik=proxy.getByRole("article",{name:"traefik traefik.service"});await expect(traefik.getByRole("button",{name:"Reload",exact:true})).toHaveCount(0);await traefik.getByRole("button",{name:"Configs",exact:true}).click();await page.getByRole("dialog").getByRole("button",{name:"Approve",exact:true}).click();
 const editor=proxy.getByRole("region",{name:"Proxy configurations"});await editor.getByLabel("Proxy configuration editor",{exact:true}).fill("entryPoints: {web: {address: ':8080'}}");await editor.getByRole("button",{name:"Review & apply",exact:true}).click();const approval=page.getByRole("dialog");await expect(approval.getByRole("button",{name:"Save & apply",exact:true})).toBeDisabled();await approval.getByRole("checkbox").check();await page.evaluate(()=>{(window as any).__proxySaveFail=true;});await approval.getByRole("button",{name:"Save & apply",exact:true}).click();await expect(proxy.getByRole("alert")).toContainText("Configuration changed outside");await expect(editor.getByLabel("Proxy configuration editor",{exact:true})).toContainText("8080");
 await page.evaluate(()=>{Object.defineProperty(document,"hidden",{configurable:true,get:()=>true});document.dispatchEvent(new Event("visibilitychange"));});await expect(editor).toHaveCount(0);expect(await page.evaluate(()=>JSON.stringify({...localStorage}))).not.toContain("8080");
});



test("Manage env previews dotenv conflicts and saves only after confirmation",async({page},testInfo)=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();const manager=page.getByRole("region",{name:"PM2",exact:true});await manager.getByRole("button",{name:"Actions for web",exact:true}).click();await page.getByRole("menuitem",{name:"Manage env",exact:true}).click();
 const env=page.getByRole("dialog",{name:"Manage env · web",exact:true});
 const editor=env.getByLabel("Environment file",{exact:true});
 await expect(editor).toHaveValue(/•/);
 await expect(editor).not.toHaveValue(/fixture-env-secret/);
 await env.getByRole("button",{name:"Show values",exact:true}).click();
 await expect(editor).toHaveValue(/TOKEN=fixture-env-secret/);
 await editor.press("Control+f");
 await expect(env.getByLabel("Find in environment")).toBeFocused();
 await env.getByLabel("Find in environment").fill("fixture-env-secret");
 await env.getByRole("button",{name:"Next",exact:true}).click();
 expect(await editor.evaluate((element: HTMLTextAreaElement)=>element.value.slice(element.selectionStart, element.selectionEnd))).toBe("fixture-env-secret");
 await env.getByLabel("Replace in environment").fill("rotated");
 await env.getByRole("button",{name:"Replace all",exact:true}).click();
 await expect(editor).toHaveValue(/TOKEN=rotated/);
 await env.getByText("Paste .env",{exact:true}).click();
 await env.getByRole("button",{name:"Show paste",exact:true}).click();
 await env.getByLabel("Paste environment variables",{exact:true}).fill('API_URL=https://new.invalid\nADDED="hello # world"\nADDED=last-value');
 await env.getByRole("button",{name:"Preview import",exact:true}).click();
 await expect(env).toContainText("Repeated keys: ADDED");
 await env.getByRole("button",{name:"Keep last occurrence",exact:true}).click();
 await env.getByRole("button",{name:"Replace all existing",exact:true}).click();
 await env.getByRole("button",{name:"Import variables",exact:true}).click();
 await expect(editor).toHaveValue(/API_URL=https:\/\/new.invalid/);
 await expect(editor).toHaveValue(/ADDED=last-value/);
 await env.getByRole("button",{name:"Hide values",exact:true}).click();
 await expect(editor).not.toHaveValue(/rotated/);
 await env.getByRole("button",{name:"Review changes",exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__envContent??null)).toBeNull();
 await expect(env).toContainText("owner only");
 await env.getByRole("button",{name:"Confirm save",exact:true}).click();
 await expect(env.getByText("Environment saved.",{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>(window as any).__envContent)).toContain("# keep");
 expect(await page.evaluate(()=>JSON.stringify({...localStorage}))).not.toContain("fixture-env-secret");

 await page.setViewportSize({width:390,height:844});expect(await env.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);await page.screenshot({path:testInfo.outputPath("manage-env-mobile.png"),animations:"disabled"});await env.getByRole("button",{name:"Done",exact:true}).click();await expect(page.getByLabel("Environment file",{exact:true})).toHaveCount(0);
});


test("Manage env blocks duplicate names and clears on app hiding",async({page})=>{
 await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();const manager=page.getByRole("region",{name:"PM2",exact:true});await manager.getByRole("button",{name:"Actions for web",exact:true}).click();await page.getByRole("menuitem",{name:"Manage env",exact:true}).click();const env=page.getByRole("dialog",{name:"Manage env · web",exact:true});await env.getByRole("button",{name:"Show values",exact:true}).click();await env.getByLabel("Environment file",{exact:true}).fill("API_URL=first\nAPI_URL=second");await expect(env.getByRole("alert")).toContainText("Duplicate keys: API_URL");await expect(env.getByRole("button",{name:"Review changes",exact:true})).toBeDisabled();await page.evaluate(()=>{Object.defineProperty(document,"hidden",{configurable:true,get:()=>true});document.dispatchEvent(new Event("visibilitychange"));});await expect(env).toHaveCount(0);expect(await page.evaluate(()=>JSON.stringify({...localStorage}))).not.toContain("fixture-env-secret");
});


test("all modals stay below both tab bars at different zooms", async ({page}, testInfo) => {
  await page.getByRole("navigation", {name:"Fixture Alpha tools"}).getByRole("button", {name:"PM2",exact:true}).click();
  const manager=page.getByRole("region",{name:"PM2",exact:true});
  await manager.getByRole("button",{name:"Actions for web",exact:true}).click();
  await page.getByRole("menuitem",{name:"Manage env",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Manage env · web",exact:true});
  await expect(dialog.getByLabel("Environment file",{exact:true})).toBeVisible();
  for(const zoom of [1, .8, 1.5]) {
    await page.evaluate(zoom=>{document.documentElement.style.zoom=String(zoom);},zoom);
    await expect.poll(async()=>{
      const bar=await page.locator('[data-secondary-tabbar]').filter({visible:true}).boundingBox();
      const backdrop=await page.locator('[data-slot="dialog-overlay"]').last().boundingBox();
      return bar&&backdrop?Math.abs(backdrop.y-bar.y-bar.height):999;
    }).toBeLessThan(2);
    const bar=(await page.locator('[data-secondary-tabbar]').filter({visible:true}).boundingBox())!;
    const box=(await dialog.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(bar.y+bar.height);
    expect(box.y+box.height).toBeLessThanOrEqual(901);
    expect(Math.abs(box.y+box.height/2-(900+bar.y+bar.height)/2)).toBeLessThan(3);
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);
  }
  await page.evaluate(()=>{document.documentElement.style.zoom="1";});
  await page.setViewportSize({width:430,height:700});
  await page.screenshot({path:testInfo.outputPath("modal-below-tabs.png"),animations:"disabled"});
  await dialog.getByRole("button",{name:"Done",exact:true}).click();
  await page.getByRole("button",{name:"Open command palette",exact:true}).click();
  const palette=page.getByRole("dialog",{name:"Go to…",exact:true});await expect(palette).toBeVisible();
  const bar=(await page.locator('[data-secondary-tabbar]').filter({visible:true}).boundingBox())!;
  expect((await page.locator('[data-slot="dialog-overlay"]').last().boundingBox())!.y).toBeCloseTo(bar.y+bar.height,0);
  await page.keyboard.press("Escape");await expect(palette).toHaveCount(0);
});


test("workspace upgrade keeps secondary tabs and live terminal sessions while tools switch", async ({ page }, testInfo) => {
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true });
  await openPageTab(page, "Terminal");
  await page.getByRole("button", { name: "New shell", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await openPageTab(page, "PM2");
  const tabs = page.getByRole("tablist", { name: "Server tools", exact: true });
  await expect(tabs.getByRole("tab", { name: "Terminal", exact: true })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "PM2", exact: true })).toHaveAttribute("aria-selected", "true");
  await tabs.getByRole("tab", { name: "Terminal", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await tabs.getByRole("button", { name: "Close Terminal tool tab", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Terminal sessions, running deployments");
  await page.getByRole("button", { name: "Close tool tab", exact: true }).click();
  await expect(tabs.getByRole("tab", { name: "Terminal", exact: true })).toHaveCount(0);
  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_terminal_open").length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_terminal_close").length)).toBe(0);
  await page.screenshot({path:testInfo.outputPath("secondary-tool-tabs.png")});
});

test("workspace upgrade stats move and collapse without restarting their sampler", async ({ page }, testInfo) => {
  await expect(page.getByRole("button", { name: "CPU live metrics details", exact: true })).toBeVisible();
  const started = await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_monitor_start").length);
  await page.getByRole("button", { name: "Collapse live stats", exact: true }).click();
  await expect(page.getByRole("button", { name: "CPU live metrics details", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Footer bar", exact: true }).click();
  await page.getByRole("navigation", { name: "Fixture Alpha tools", exact: true }).getByRole("button", {name:"Overview",exact:true}).click();
  const footer=page.getByRole("region",{name:"Server stats footer",exact:true});
  await expect(footer.getByRole("button", {name:"Expand live stats",exact:true})).toBeVisible();
  await footer.getByRole("button",{name:"Expand live stats",exact:true}).click();
  await expect(footer.getByRole("button",{name:"CPU live metrics details",exact:true})).toBeVisible();
  expect(await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_monitor_start").length)).toBe(started);
  await page.reload();
  await expect(page.getByRole("region",{name:"Server stats footer",exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath("footer-live-stats.png")});
});

test("workspace upgrade icon labels and split dividers stay beneath modals", async ({ page }, testInfo) => {
  const edit=page.getByRole("button",{name:"Edit connection",exact:true});
  expect((await edit.boundingBox())!.width).toBeLessThanOrEqual(36);
  await edit.hover();await expect(page.getByRole("tooltip")).toHaveText("Edit connection");
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true});
  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await page.getByRole("button",{name:"Split right",exact:true}).click();
  await page.getByRole("button",{name:"Rename",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Rename terminal",exact:true});await expect(dialog).toBeVisible();
  const area=await dialog.boundingBox();
  const sash=await page.locator('.pilot-terminal-theme .dv-sash:visible').first().boundingBox();
  expect(area).not.toBeNull();expect(sash).not.toBeNull();
  const x=sash!.x+sash!.width/2,y=area!.y+area!.height/2;
  expect(x).toBeGreaterThan(area!.x);expect(x).toBeLessThan(area!.x+area!.width);
  expect(await dialog.evaluate((element,{x,y})=>element.contains(document.elementFromPoint(x,y)),{x,y})).toBe(true);
  await page.screenshot({path:testInfo.outputPath("split-under-modal.png")});
});

test("workspace upgrade manually locates a nonstandard proxy without enabling mutations", async ({ page }) => {
  await page.evaluate(() => { (window as any).__proxyCustomLocation=true; });
  await page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true}).getByRole("button",{name:"Proxy",exact:true}).click();
  const proxy=page.getByRole("region",{name:"Proxy managers",exact:true});
  await proxy.getByLabel("Proxy configuration location (optional)",{exact:true}).fill("/var/www/caddy");
  await proxy.getByRole("button",{name:"Find location",exact:true}).click();
  await expect(proxy.getByRole("region",{name:"Proxy location evidence",exact:true})).toContainText("/var/www/caddy");
  const card=proxy.locator("article").filter({hasText:"caddy.service"});
  await expect(card.getByRole("button",{name:"Reload",exact:true})).toBeDisabled();
  expect(await page.evaluate(() => (window as any).__proxyExecuted.some((operation:string)=>["save","reload","restart","restore"].includes(operation)))).toBe(false);
});


test("layout correction migrates stats to the app footer and keeps SSH data inside Info", async ({ page }, testInfo) => {
  await expect(page.getByRole("region",{name:"Server stats footer",exact:true})).toBeVisible();
  await expect(page.locator('[data-stats-position="top"]')).toHaveCount(0);
  await expect(page.getByText("SSH · 3",{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_incoming_connections").length)).toBe(0);
  await page.locator('summary[aria-label="Connection details"]').filter({visible:true}).click();
  const info=page.getByRole("region",{name:"SSH connections",exact:true});
  await expect(info).toContainText("SSH connections · 3");
  await expect(info).not.toContainText("Includes other users");
  await expect(info).not.toContainText("Snapshot");
  await page.locator('summary[aria-label="Connection details"]').filter({visible:true}).click();
  await page.getByRole("button",{name:"Disconnect",exact:true}).click();
  const modal=page.getByRole("dialog");await expect(modal).toBeVisible();
  const header=await page.locator('[data-secondary-tabbar]').filter({visible:true}).boundingBox();
  const backdrop=await page.locator('[data-slot="dialog-overlay"]').boundingBox();
  expect(backdrop!.y).toBeGreaterThanOrEqual(header!.y+header!.height-1);
  await page.screenshot({path:testInfo.outputPath("clear-secondary-tabs.png")});
});

test("layout correction splits PM2 and Terminal, resizes/swaps/unsplits without recreating shells", async ({ page }, testInfo) => {
  await openPageTab(page, "Terminal");
  await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await openPageTab(page, "PM2", true);
  const terminal=page.getByRole("region",{name:"Terminal tool view",exact:true});
  const pm2=page.getByRole("region",{name:"PM2 tool view",exact:true});
  await expect(terminal).toBeVisible();await expect(pm2).toBeVisible();
  expect((await terminal.boundingBox())!.x).toBeLessThan((await pm2.boundingBox())!.x);
  const divider=page.getByRole("separator",{name:"Resize split tools",exact:true});
  await divider.focus();await divider.press("ArrowRight");await expect(divider).toHaveAttribute("aria-valuenow","55");
  await page.getByRole("button",{name:"Swap split views",exact:true}).click();
  expect((await terminal.boundingBox())!.x).toBeGreaterThan((await pm2.boundingBox())!.x);
  await page.screenshot({path:testInfo.outputPath("split-secondary-tools.png")});
  await page.clock.fastForward(250);
  const stored=await page.evaluate((id)=>JSON.parse(JSON.parse(localStorage.getItem("__fixture_documents")??"{}")["vps-pilot:sample-workspace:v1"]).servers[`remote:${id}`], first);
  expect(stored.splitTools).toEqual(["pm2","terminal"]);expect(stored.splitRatio).toBe(55);
  await page.getByRole("tab",{name:/Fixture Beta/}).click();
  await expect(divider).toBeHidden();
  await page.getByRole("tab",{name:/Fixture Alpha/}).click();
  await expect(terminal).toBeVisible();await expect(pm2).toBeVisible();
  await page.getByRole("button",{name:"Unsplit tools",exact:true}).click();
  await expect(terminal).toBeVisible();await expect(pm2).toBeHidden();
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_terminal_open").length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((call:any)=>call.cmd==="ssh_terminal_close").length)).toBe(0);
});

async function openPageTab(page: any, name: string, split = false) {
  await page.getByRole("navigation", {name:"Fixture Alpha tools",exact:true}).getByRole("button",{name,exact:true}).click({button:"right"});
  await page.getByRole("menuitem", {name:split ? "Open in new tab with split view" : "Open in new tab",exact:true}).click();
}

test("browser tabs use explicit sidebar menus and drag to reorder without creating tabs on navigation", async ({page}, testInfo) => {
  const tabs=page.getByRole("tablist",{name:"Server tools",exact:true});
  await expect(tabs.getByRole("tab")).toHaveCount(0);
  await page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true}).getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(tabs.getByRole("tab")).toHaveCount(0);
  await openPageTab(page,"PM2");await openPageTab(page,"Files");
  await expect(tabs.getByRole("tab")).toHaveText(["PM2","Files"]);
  const from=(await tabs.getByRole("tab",{name:"Files",exact:true}).boundingBox())!;
  const to=(await tabs.getByRole("tab",{name:"PM2",exact:true}).boundingBox())!;
  await page.mouse.move(from.x+from.width/2,from.y+from.height/2);await page.mouse.down();
  await page.mouse.move(to.x+4,to.y+to.height/2,{steps:18});await page.mouse.up();
  await expect(tabs.getByRole("tab")).toHaveText(["Files","PM2"]);
  await expect.poll(async () => {
    await page.clock.fastForward(200);
    return page.evaluate(id => {
      const saved = JSON.parse(localStorage.getItem("__fixture_documents") ?? "{}")["vps-pilot:sample-workspace:v1"];
      return saved ? JSON.parse(saved).servers[`remote:${id}`]?.toolTabs : null;
    }, first);
  }).toEqual(["files","pm2"]);
  await page.reload();
  await expect(tabs.getByRole("tab")).toHaveText(["Files","PM2"]);
  await page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true}).getByRole("button",{name:"Overview",exact:true}).click();
  await expect(tabs.getByRole("tab")).toHaveText(["Files","PM2"]);
  await page.screenshot({path:testInfo.outputPath("explicit-tool-tabs.png")});
});

test("browser tabs Shift-select two tools for split and retain the live shell across navigation", async ({page},testInfo) => {
  await openPageTab(page,"Terminal");await page.getByRole("button",{name:"New shell",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await openPageTab(page,"PM2");
  const tabs=page.getByRole("tablist",{name:"Server tools",exact:true});
  await tabs.getByRole("tab",{name:"Terminal",exact:true}).click();
  await tabs.getByRole("tab",{name:"PM2",exact:true}).click({modifiers:["Shift"]});
  await expect(tabs.getByRole("tab",{selected:true})).toHaveCount(2);
  await page.getByRole("button",{name:"Split selected tabs",exact:true}).click();
  await expect(page.getByRole("region",{name:"Terminal tool view",exact:true})).toBeVisible();
  await expect(page.getByRole("region",{name:"PM2 tool view",exact:true})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath("selected-tool-split.png")});
  await page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true}).getByRole("button",{name:"Files",exact:true}).click();
  await expect(tabs.getByRole("tab")).toHaveText(["Terminal","PM2"]);
  await expect(page.getByRole("region",{name:"PM2 tool view",exact:true})).toBeHidden();
  await tabs.getByRole("tab",{name:"Terminal",exact:true}).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await expect(page.getByRole("region",{name:"PM2 tool view",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_open").length)).toBe(1);
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_close").length)).toBe(0);
});

test("browser tabs connection buttons show state and primary Connect opens only that VPS authentication", async ({page},testInfo) => {
  await page.evaluate(()=>(window as any).__connectionPresentation="disconnected");await page.clock.fastForward(2100);
  const primary=page.getByRole("button",{name:"Connect to Fixture Alpha",exact:true});
  await expect(primary).toBeVisible();await expect(primary).toHaveCSS("color","rgb(240, 199, 121)");await expect(primary).toHaveAttribute("data-connection-state","disconnected");await expect(primary).toHaveClass(/connection-attention/);
  await expect(page.getByRole("button",{name:"Connect",exact:true})).toHaveAttribute("data-connection-state","disconnected");
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_inspect").length)).toBe(0);
  await page.getByRole("tab",{name:/Fixture Beta/}).click();await primary.click();
  const dialog=page.getByRole("dialog",{name:"Connect to Fixture Alpha",exact:true});await expect(dialog).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_inspect").map((c:any)=>c.profileId))).toEqual([first]);
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_connect").length)).toBe(0);
  await page.keyboard.press("Escape");await expect(dialog).toHaveCount(0);
  await page.evaluate(()=>(window as any).__connectionPresentation="failed");await page.clock.fastForward(2100);
  await expect(primary).toHaveAttribute("data-connection-state","failed");await expect(primary).toHaveCSS("color","rgb(255, 153, 158)");await expect(primary).not.toHaveClass(/connection-attention/);
  await expect(page.getByRole("button",{name:"Connect",exact:true})).toHaveAttribute("data-connection-state","failed");
  await page.evaluate(()=>(window as any).__connectionPresentation="connected");await page.clock.fastForward(2100);
  const connected=page.getByRole("button",{name:"Disconnect from Fixture Alpha",exact:true});await expect(connected).toHaveAttribute("data-connection-state","connected");await expect(connected).toHaveCSS("color","rgb(134, 214, 164)");
  await connected.click();await expect(page.getByRole("dialog")).toContainText("Disconnect from Fixture Alpha?");
  await page.getByRole("button",{name:"Stay connected",exact:true}).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.emulateMedia({reducedMotion:"reduce"});await page.evaluate(()=>(window as any).__connectionPresentation="disconnected");await page.clock.fastForward(2100);
  expect(await primary.evaluate(el=>getComputedStyle(el).animationName)).toBe("none");
  await page.screenshot({path:testInfo.outputPath("connection-affordances.png"),animations:"disabled"});
  await page.getByRole("button",{name:"Close Fixture Alpha SSH tab",exact:true}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Disconnect and close",exact:true}).click();
  await expect(page.getByRole("tab",{name:/Fixture Alpha/})).toHaveCount(0);
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();
  await page.getByRole("article",{name:"Fixture Alpha server",exact:true}).getByRole("button",{name:"Open workspace",exact:true}).click();
  await expect(page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true})).toBeVisible();
  await page.clock.fastForward(500);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_inspect").length)).toBe(1);
});


test("PM2 consoles close pending logs and open selected project directories in terminal tabs",async({page})=>{
  await page.evaluate(()=>{(window as any).__pm2Extra=true;});
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true});
  await nav.getByRole("button",{name:"PM2",exact:true}).click();
  const pm2=page.getByRole("region",{name:"PM2",exact:true});
  await expect(pm2.getByRole("button",{name:"New workflow",exact:true})).toHaveCount(0);
  await pm2.getByRole("button",{name:"Actions for web",exact:true}).click();
  await page.getByRole("menuitem",{name:"Logs",exact:true}).click();
  const logs=pm2.getByRole("region",{name:"PM2 process logs",exact:true});
  await expect(logs).toContainText("fixture log entry");
  expect((await logs.locator("pre").boundingBox())!.height).toBeGreaterThanOrEqual(900);
  await logs.getByRole("button",{name:"Close logs",exact:true}).click();
  await expect(logs).toHaveCount(0);
  await page.evaluate(()=>{(window as any).__holdPm2Logs=true;});
  await pm2.getByRole("button",{name:"Actions for web",exact:true}).click();
  await page.getByRole("menuitem",{name:"Logs",exact:true}).click();
  await expect(logs).toContainText("Loading logs");
  await logs.getByRole("button",{name:"Close logs",exact:true}).click();
  await page.evaluate(()=>(window as any).__releasePm2Logs());
  await expect(logs).toHaveCount(0);
  await pm2.getByRole("checkbox",{name:"web",exact:true}).check();
  await pm2.getByRole("checkbox",{name:"api",exact:true}).check();
  await pm2.getByRole("button",{name:"Open in Terminal",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_open").map((c:any)=>c.cwd))).toEqual(["/home/tester","/home/tester/api"]);
  await expect(page.getByRole("tab",{name:"Terminal",exact:true})).toBeVisible();
  await expect(page.getByText("api",{exact:true}).filter({visible:true}).first()).toBeVisible();
  const tab=page.getByRole("tab",{name:"Terminal",exact:true});
  expect(await tab.evaluate(el=>parseFloat(getComputedStyle(el).borderBottomLeftRadius))).toBeGreaterThan(0);
  await nav.getByRole("button",{name:"PM2",exact:true}).click();
  await nav.getByRole("button",{name:"Terminal",exact:true}).click();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_open").length)).toBe(2);
  await page.reload();
  await page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true}).getByRole("button",{name:"Terminal",exact:true}).click();
  await expect(page.getByRole("button",{name:"Start shell on Fixture Alpha",exact:true})).toBeVisible();
  await expect(page.locator(".dv-tabs-container").getByText("web",{exact:true})).toBeVisible();
  await expect(page.locator(".dv-tabs-container").getByText("api",{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_open"))).toEqual([]);
});

test("Docker consoles open below the row with copyable database URLs and private client parameters",async({page,context},testInfo)=>{
  await context.grantPermissions(["clipboard-read","clipboard-write"]);
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
  const docker=page.getByRole("region",{name:"Fixture Alpha Docker",exact:true});
  await docker.getByRole("button",{name:"Open terminal for web",exact:true}).click();
  const consoleView=docker.getByRole("region",{name:"web console",exact:true});
  await expect(consoleView.getByRole("textbox",{name:"Fixture Alpha interactive terminal",exact:true})).toBeVisible();
  const box=(await consoleView.boundingBox())!;
  const row=(await docker.getByRole("button",{name:"web",exact:true}).locator("xpath=ancestor::tr").boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(row.y+row.height-1);
  expect(box.width).toBeGreaterThanOrEqual(row.width-2);
  expect(box.height).toBeGreaterThanOrEqual(675);
  await docker.getByRole("button",{name:"Open database for web",exact:true}).click();
  await consoleView.getByRole("textbox",{name:"Console database username",exact:true}).fill("app@user");
  await consoleView.getByRole("textbox",{name:"Console database name",exact:true}).fill("app/db");
  await consoleView.getByLabel("Connection URL password",{exact:true}).fill("fixture:p@ss");
  await expect(consoleView.getByLabel("Database connection URL",{exact:true})).toHaveAttribute("type","password");
  await consoleView.getByRole("button",{name:"Copy connection URL",exact:true}).click();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe("postgresql://app%40user:fixture%3Ap%40ss@web:5432/app%2Fdb");
  await consoleView.getByRole("button",{name:"Open psql terminal",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_terminal_open").at(-1).database)).toEqual({engine:"postgres",username:"app@user",database:"app/db",authDatabase:"admin"});
  expect(await page.evaluate(()=>JSON.stringify({calls:(window as any).__calls,storage:{...localStorage}}))).not.toContain("fixture:p@ss");
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"PM2",exact:true}).click();
  await page.getByRole("navigation",{name:"Fixture Alpha tools"}).getByRole("button",{name:"Docker",exact:true}).click();
  await expect(consoleView.getByLabel("Connection URL password",{exact:true})).toHaveValue("");
  await consoleView.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("docker-inline-console.png")});
  await page.setViewportSize({width:720,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await consoleView.getByRole("button",{name:"Close web console",exact:true}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Close console",exact:true}).click();
  await expect(consoleView).toHaveCount(0);
});


test("PM2 Git column shows compact icons and cached useful details without requests on hover",async({page},testInfo)=>{
  await page.evaluate(()=>{(window as any).__pm2Extra=true;});
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true});
  await nav.getByRole("button",{name:"PM2",exact:true}).click();
  const pm2=page.getByRole("region",{name:"PM2",exact:true});
  const status=pm2.getByRole("button",{name:/Git status for web: main/});
  await expect(status).toHaveText("2");
  const count=()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_pm2_status"&&c.git).length);
  expect(await count()).toBe(1);
  await status.hover();await page.clock.runFor(500);
  const details=page.getByRole("dialog",{name:"Git details for web",exact:true});
  await expect(details).toContainText("5 local branches");
  await expect(details).toContainText("3 behind · 1 ahead");
  await expect(details).toContainText("1 modified · 1 untracked");
  await expect(details).toContainText("bun.lock");
  await page.screenshot({path:testInfo.outputPath("pm2-git-details.png")});
  expect(await count()).toBe(1);
  await page.keyboard.press("Escape");
  await status.click();await expect(details).toBeVisible();await page.keyboard.press("Escape");
  await pm2.getByRole("button",{name:/Git status for api: No Git repository/}).click();
  await expect(page.getByRole("dialog",{name:"Git details for api",exact:true})).toContainText("No Git repository");
  expect(await count()).toBe(1);
  await page.keyboard.press("Escape");
  await nav.getByRole("button",{name:"Overview",exact:true}).click();await nav.getByRole("button",{name:"PM2",exact:true}).click();
  expect(await count()).toBe(1);
  await pm2.getByRole("button",{name:"Refresh",exact:true}).click();
  await expect.poll(count).toBe(2);
  expect(await page.evaluate(()=>JSON.stringify({...localStorage}))).not.toContain("install.log");
});

test("Files grid uses filled icons, two-line names and compact selection without extra requests",async({page},testInfo)=>{
  const files=await openFileManager(page);const grid=files.getByRole("grid",{name:"Remote files",exact:true});
  await files.getByRole("button",{name:"Grid view",exact:true}).click();
  const folder=grid.getByRole("button",{name:"assets",exact:true});
  await expect(folder.locator("svg").first()).toHaveClass(/size-14/);
  expect((await folder.locator("svg").first().boundingBox())!.height).toBe(56);
  await files.getByRole("checkbox",{name:"Select assets",exact:true}).check();
  await expect(grid.locator('[aria-selected="true"]')).toHaveCount(1);
  await page.screenshot({path:testInfo.outputPath("files-grid-refined.png")});
  await page.setViewportSize({width:720,height:900});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(await page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_files_size").length)).toBe(0);
});

test("terminal height drags and full view covers the sidebar without reopening shells", async ({ page }) => {
  await page.getByRole("navigation", { name: "Fixture Alpha tools" }).getByRole("button", { name: "Terminal", exact: true }).click();
  await page.getByRole("button", { name: "New shell", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  const terminal = page.getByRole("region", { name: "Fixture Alpha live terminals" });
  const handle = page.getByRole("button", { name: "Resize terminal height", exact: true });
  const before = await terminal.boundingBox();
  await handle.scrollIntoViewIfNeeded();
  const grip = await handle.boundingBox();
  if (!before || !grip) throw new Error("Missing terminal bounds");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 120, { steps: 5 });
  await page.mouse.up();
  expect((await terminal.boundingBox())!.height).toBeGreaterThan(before.height + 80);
  await page.getByRole("button", { name: "Full terminal view", exact: true }).click();
  await expect(page.getByRole("button", { name: "Exit full view", exact: true })).toBeVisible();
  expect(await terminal.evaluate((element) => element.contains(document.elementFromPoint(25, 260)))).toBe(true);
  await page.getByRole("button", { name: "Exit full view", exact: true }).click();
  expect((await terminal.boundingBox())!.height).toBeGreaterThan(before.height + 80);
  expect(await page.evaluate(() => (window as any).__calls.filter((call: any) => call.cmd === "ssh_terminal_open").length)).toBe(1);
});


test("Application checks once, reviews installs and uninstalls, and never persists credentials",async({page},testInfo)=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true});
  await nav.getByRole("button",{name:"Application",exact:true}).click();
  const app=page.getByRole("region",{name:"Application",exact:true});
  const neovim=app.getByRole("article",{name:"Neovim application",exact:true});
  await expect(neovim).toContainText("Not installed");
  const scans=()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_applications_scan").length);
  expect(await scans()).toBe(1);
  await neovim.getByRole("button",{name:"Install",exact:true}).click();
  let dialog=page.getByRole("dialog",{name:"Install Neovim?",exact:true});
  await expect(dialog).toContainText("Fixture Alpha");await expect(dialog).toContainText("tester@alpha.invalid");await expect(dialog).toContainText("0.11.5");
  expect(await page.evaluate(()=>(window as any).__applicationApplyCount??0)).toBe(0);
  await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  await neovim.getByRole("button",{name:"Install",exact:true}).click();
  dialog=page.getByRole("dialog",{name:"Install Neovim?",exact:true});
  await dialog.getByLabel("Sudo password",{exact:true}).fill("fixture-application-password");
  await dialog.getByRole("button",{name:"Install",exact:true}).click();
  await expect(neovim).toContainText("Installed");await expect(neovim.getByRole("button",{name:"Uninstall",exact:true})).toBeEnabled();
  await nav.getByRole("button",{name:"Overview",exact:true}).click();await nav.getByRole("button",{name:"Application",exact:true}).click();expect(await scans()).toBe(1);
  await neovim.getByRole("button",{name:"Uninstall",exact:true}).click();
  dialog=page.getByRole("dialog",{name:"Uninstall Neovim?",exact:true});await expect(dialog).toContainText("Configuration and recovery files are preserved");
  await dialog.getByRole("button",{name:"Uninstall",exact:true}).click();await expect(neovim).toContainText("Not installed");
  expect(await page.evaluate(()=>JSON.stringify({storage:{...localStorage},calls:(window as any).__calls}))).not.toContain("fixture-application-password");
  await page.screenshot({path:testInfo.outputPath("application-page.png")});
});

test("Application root workflow needs confirmation without a sudo password and blocks failed dependency reviews",async({page},testInfo)=>{
  await page.evaluate(()=>localStorage.setItem("__fixture_root_profile","1"));await page.reload();
  await page.getByRole("button",{name:"Fleet home",exact:true}).click();await page.getByRole("article",{name:"Root Fixture server",exact:true}).getByRole("button",{name:"Open workspace",exact:true}).click();
  await page.getByRole("navigation",{name:"Root Fixture tools",exact:true}).getByRole("button",{name:"Application",exact:true}).click();
  const app=page.getByRole("region",{name:"Application",exact:true});await expect(app).toContainText("AlmaLinux 9 · User tools: root (/root)");
  const neovim=app.getByRole("article",{name:"Neovim application",exact:true});await neovim.getByRole("button",{name:"Install",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Install Neovim?",exact:true});await expect(dialog).toContainText("root@alpha.invalid");await expect(dialog.getByLabel("Sudo password",{exact:true})).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath("application-root-confirmation.png")});
  await dialog.getByRole("button",{name:"Install",exact:true}).click();await expect(neovim.getByRole("button",{name:"Uninstall",exact:true})).toBeEnabled();
  await page.evaluate(()=>{(window as any).__applicationReviewFailure=true;});await neovim.getByRole("button",{name:"Uninstall",exact:true}).click();await expect(app.getByRole("alert")).toContainText("dependent packages");
  expect(await page.evaluate(()=>(window as any).__applicationApplyCount)).toBe(1);
  await page.setViewportSize({width:720,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("Application discards late reviews on navigation and requires a new review after failures",async({page})=>{
  const nav=page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true});await nav.getByRole("button",{name:"Application",exact:true}).click();
  const app=page.getByRole("region",{name:"Application",exact:true});const neovim=app.getByRole("article",{name:"Neovim application",exact:true});
  await page.evaluate(()=>{(window as any).__holdApplicationReview=true;});await neovim.getByRole("button",{name:"Install",exact:true}).click();
  await expect(app.getByRole("status")).toContainText("Preparing");await nav.getByRole("button",{name:"Overview",exact:true}).click();
  await page.evaluate(()=>(window as any).__releaseApplicationReview());await expect.poll(()=>page.evaluate(()=>(window as any).__calls.filter((c:any)=>c.cmd==="ssh_applications_reject").length)).toBe(1);
  await expect(page.getByRole("dialog",{name:"Install Neovim?",exact:true})).toHaveCount(0);
  await page.evaluate(()=>{(window as any).__holdApplicationReview=false;(window as any).__applicationApplyFailure=true;});await nav.getByRole("button",{name:"Application",exact:true}).click();
  await neovim.getByRole("button",{name:"Install",exact:true}).click();await page.getByRole("dialog",{name:"Install Neovim?",exact:true}).getByRole("button",{name:"Install",exact:true}).click();
  await expect(app.getByRole("alert")).toContainText("verification failed");await expect(neovim).toContainText("Unknown");await expect(neovim.getByRole("button",{name:"Install",exact:true})).toBeDisabled();
  expect(await page.evaluate(()=>(window as any).__applicationApplyCount)).toBe(1);
  await app.getByRole("button",{name:"Check installed",exact:true}).click();await expect(neovim).toContainText("Not installed");
});


test("Application prerequisites have a separate confirmation and do not reuse the sudo password",async({page})=>{
  await page.getByRole("navigation",{name:"Fixture Alpha tools",exact:true}).getByRole("button",{name:"Application",exact:true}).click();
  const app=page.getByRole("region",{name:"Application",exact:true});const neovim=app.getByRole("article",{name:"Neovim application",exact:true});await expect(neovim).toContainText("Not installed");
  await page.evaluate(()=>{(window as any).__applicationNeedsCA=true;});await neovim.getByRole("button",{name:"Install",exact:true}).click();
  const prerequisites=page.getByRole("dialog",{name:"Install prerequisites for Neovim?",exact:true});await expect(prerequisites).toContainText("CA certificates first");
  await prerequisites.getByLabel("Sudo password",{exact:true}).fill("fixture-prerequisite-password");await prerequisites.getByRole("button",{name:"Install",exact:true}).click();
  const download=page.getByRole("dialog",{name:"Install Neovim?",exact:true});await expect(download).toBeVisible();await expect(download.getByLabel("Sudo password",{exact:true})).toHaveValue("");
  expect(await page.evaluate(()=>(window as any).__applicationApplyCount)).toBe(1);await download.getByRole("button",{name:"Cancel",exact:true}).click();await expect(neovim).toContainText("Not installed");
});

test("port forwarding supports both directions and persists saved tunnels across navigation", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Fleet home", exact: true }).click();
  await page.getByRole("button", { name: "Port Forwarding", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Port Forwarding" })).toBeVisible();
  const from = page.getByRole("combobox", { name: "From", exact: true });
  const to = page.getByRole("combobox", { name: "To", exact: true });
  const start = page.getByRole("button", { name: "Start Forwarding" });
  await expect(start).toBeDisabled();
  const portInput = page.getByRole("spinbutton", { name: "From Port", exact: true });
  const fromBox = await from.boundingBox();
  const portBox = await portInput.boundingBox();
  expect(fromBox?.height).toBe(portBox?.height);
  expect(fromBox?.width).toBe(portBox?.width);
  await from.click();
  await expect(page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Fixture Alpha", exact: true })).toBeVisible();
  await expect(from).toHaveAttribute("data-slot", "select-trigger");
  await expect(portInput).toHaveAttribute("data-slot", "input");
  await expect(start).toHaveAttribute("data-slot", "button");
  const popup = page.locator('[data-slot="select-content"]');
  await expect(popup).toHaveCSS("opacity", "1");
  const popupBox = await popup.boundingBox();
  expect(popupBox!.y).toBeGreaterThanOrEqual(fromBox!.y + fromBox!.height);
  await page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Fixture Alpha", exact: true }).click();
  await to.click();
  await expect(page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Fixture Alpha", exact: true })).toHaveAttribute("aria-disabled", "true");
  await page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Host", exact: true }).click();
  await from.click();
  await expect(page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Host", exact: true })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await page.getByLabel("From Port", { exact: true }).fill("3000");
  await page.getByLabel("To Port", { exact: true }).fill("65536");
  await expect(start).toBeDisabled();
  await page.getByLabel("To Port", { exact: true }).fill("8080");
  await start.click();
  await expect(page.getByText("Fixture Alpha:3000", { exact: true })).toBeVisible();
  await expect(page.getByText("Host:8080", { exact: true })).toBeVisible();
  await to.click();
  await page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Fixture Beta", exact: true }).click();
  await expect(from).toContainText("Fixture Alpha");
  await page.getByLabel("From Port", { exact: true }).fill("4000");
  await page.getByLabel("To Port", { exact: true }).fill("9000");
  await start.click();
  const relay = page.getByRole("listitem").filter({ hasText: "Fixture Alpha:4000" });
  await expect(relay).toContainText("Fixture Beta:9000");
  await relay.getByRole("button", { name: "Delete forward" }).click();
  await page.getByRole("dialog", { name: "Delete port forward?" }).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(relay).toHaveCount(0);
  await from.click();
  await page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Host", exact: true }).click();
  await expect(to).toContainText("Fixture Beta");
  await page.getByLabel("From Port", { exact: true }).fill("4000");
  await page.getByLabel("To Port", { exact: true }).fill("9000");
  await start.click();
  await expect(page.getByText("Host:4000", { exact: true })).toBeVisible();
  await expect(page.getByText("Fixture Beta:9000", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("forwarding-active.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  const forwardingPage = page.getByRole("main", { name: "Port Forwarding", exact: true });
  await expect(forwardingPage).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await forwardingPage.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const source = await from.boundingBox();
    const destination = await to.boundingBox();
    expect(source?.width).toBe(destination?.width);
    expect(destination!.y).toBeGreaterThan(source!.y);
    await page.getByRole("button", { name: "Stop", exact: true }).last().scrollIntoViewIfNeeded();
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole("button", { name: "Fleet home", exact: true }).click();
  await page.getByRole("button", { name: "Port Forwarding", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(2);
  const saved = page.getByRole("listitem").filter({ hasText: "Fixture Alpha:3000" });
  await saved.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(saved.getByText("Stopped", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("forwarding-stopped.png") });
  await saved.getByRole("button", { name: "Start", exact: true }).click();
  await expect(saved.getByText("Active", { exact: true })).toBeVisible();
  await saved.getByRole("button", { name: "Delete forward" }).click();
  const confirmation = page.getByRole("dialog", { name: "Delete port forward?" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toHaveCSS("opacity", "1");
  await page.screenshot({ path: testInfo.outputPath("forwarding-delete.png") });
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(saved).toBeVisible();
  await saved.getByRole("button", { name: "Stop" }).click();
  await expect(saved.getByText("Stopped", { exact: true })).toBeVisible();
  await page.reload();
  await expect(saved.getByRole("button", { name: "Start" })).toBeVisible();
  await saved.getByRole("button", { name: "Delete forward" }).click();
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(saved).toHaveCount(0);
  await expect(page.getByText("Fixture Beta:9000", { exact: true })).toBeVisible();
});

test("port forwarding is reachable from a VPS and double Space opens global search", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Fixture Alpha tools" });
  const palette = page.getByRole("dialog", { name: "Go to…", exact: true });
  await expect(nav.getByRole("button", { name: "Port Forwarding", exact: true })).toBeVisible();
  await nav.getByRole("button", { name: "Port Forwarding", exact: true }).click();
  await expect(page.getByRole("main", { name: "Port Forwarding" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Port Forwarding", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("button", { name: "Docker", exact: true })).toBeVisible();
  const firewall = nav.getByRole("button", { name: "UFW Firewall", exact: true });
  await firewall.click();
  await expect(firewall).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("main", { name: "Port Forwarding" })).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(palette).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(palette.getByRole("combobox", { name: "Search servers and tools" })).toBeFocused();
  await palette.getByRole("combobox").fill("port forwarding");
  await expect(palette.getByRole("option", { name: /Port Forwarding/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main", { name: "Port Forwarding" })).toBeVisible();

  await page.getByRole("button", { name: "Fleet home", exact: true }).click();
  const search = page.getByRole("textbox", { name: "Search fleet" });
  await search.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await expect(search).toHaveValue("  ");
  await expect(palette).toHaveCount(0);

  await page.getByRole("tab", { name: /Fixture Alpha/ }).click();
  await nav.getByRole("button", { name: "Terminal", exact: true }).click();
  await page.getByRole("button", { name: "New shell", exact: true }).click();
  await expect(page.getByText(/Connected · normal shell/)).toBeVisible();
  await page.locator(".xterm-helper-textarea").first().focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await expect(palette).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});

test("one forwarding source can start multiple independent destinations", async ({ page }) => {
  await page.getByRole("button", { name: "Port Forwarding", exact: true }).click();
  await page.getByRole("combobox", { name: "From", exact: true }).click();
  await page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Fixture Alpha", exact: true }).click();
  await page.getByLabel("From Port", { exact: true }).fill("18080");
  await page.getByRole("combobox", { name: "To", exact: true }).click();
  await page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Host", exact: true }).click();
  await page.getByLabel("To Port", { exact: true }).fill("8080");
  await page.getByRole("button", { name: "Add destination" }).click();
  const second = page.getByRole("combobox", { name: "To 2", exact: true });
  const start = page.getByRole("button", { name: "Start Forwarding" });
  await second.click();
  await expect(page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Fixture Alpha", exact: true })).toHaveAttribute("aria-disabled", "true");
  await page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Host", exact: true }).click();
  await expect(start).toBeDisabled();
  await second.click();
  await page.locator('[data-slot="select-content"][data-open]').getByRole("option", { name: "Fixture Beta", exact: true }).click();
  await page.getByLabel("To Port 2", { exact: true }).fill("9000");
  await start.click();

  const hostForward = page.getByRole("listitem").filter({ hasText: "Host:8080" });
  const remoteForward = page.getByRole("listitem").filter({ hasText: "Fixture Beta:9000" });
  await expect(hostForward).toContainText("Fixture Alpha:18080");
  await expect(remoteForward).toContainText("Fixture Alpha:18080");
  await hostForward.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(hostForward.getByRole("button", { name: "Start", exact: true })).toBeVisible();
  await expect(remoteForward.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
});
