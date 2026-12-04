import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
const wrapper = new URL('./ios-simulator-ui/react-native-curl.sh', import.meta.url);
const version = '0.88.1';
const artifact = 'https://repo.reactnative.dev/maven2/com/facebook/react/react-native-artifacts/0.88.1/react-native-artifacts-0.88.1-reactnative-core-release.tar.gz';
const flags = ['--fail','--proto','=https','--proto-redir','=https','--connect-timeout','20','--max-time','150','--speed-limit','1024','--speed-time','45','--retry','2','--retry-all-errors','--retry-max-time','240'];
function invoke(args, exit = 0, selectedVersion = version) {
  const temp=mkdtempSync(join(tmpdir(),'rn-curl-test-'));
  try {
    const fake=join(temp,'curl');
    writeFileSync(fake, '#!/usr/bin/env bash\nprintf "%s\\0" "$@"\nexit '+exit+'\n', {mode:0o700});
    return spawnSync('bash',[decodeURIComponent(wrapper.pathname),...args],{env:{...process.env,ONESA_REAL_CURL:fake,ONESA_REACT_NATIVE_VERSION:selectedVersion},encoding:'utf8'});
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
test('locked official React Native archives get bounded download recovery', () => {
  for (const host of ['repo.reactnative.dev','repo1.maven.org','repo.maven.apache.org']) {
    for (const component of ['core','dependencies']) for (const configuration of ['debug','release']) {
      const url=artifact.replace('repo.reactnative.dev',host).replace('core-release',component+'-'+configuration);
      const args=['-A','react-native-'+version,url,'-Lo','temporary'];
      const result=invoke(args);
      assert.equal(result.status,0,result.stderr);
      assert.deepEqual(result.stdout.slice(0,-1).split('\0'),[...flags,...args]);
    }
  }
});
test('checksum checks, foreign hosts, wrong versions and unrelated requests pass through',()=>{
  for (const url of [artifact+'.sha256',artifact.replace('0.88.1','0.88.2'),artifact.replace('repo.reactnative.dev','repo.reactnative.dev.invalid'),artifact.replace('https:','http:'),'https://example.invalid/file']) {
    const args=['-L',url];
    const result=invoke(args);
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(result.stdout.slice(0,-1).split('\0'),args);
  }
});
test('transport errors remain nonzero and invalid locked versions fail before curl',()=>{
  assert.equal(invoke([artifact,'-Lo','temporary'],56).status,56);
  assert.equal(invoke([artifact],0,'nightly').status,2);
});
