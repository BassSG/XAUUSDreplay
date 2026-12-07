import assert from 'node:assert/strict';
import test from 'node:test';
import {taproReceiverConfig,taproReceiverLabel} from '../src/lib/tapro-receiver-config.ts';

test('static GitHub Pages build is CSV-only when no receiver URL is configured',()=>{
 assert.deepEqual(taproReceiverConfig(undefined,false),{enabled:false,origin:'',eventsUrl:'',streamUrl:''});
 assert.deepEqual(taproReceiverConfig('',false),{enabled:false,origin:'',eventsUrl:'',streamUrl:''});
 assert.deepEqual(taproReceiverConfig('   ',false),{enabled:false,origin:'',eventsUrl:'',streamUrl:''});
 assert.equal(taproReceiverLabel('csv'),'CSV');
});

test('an explicit HTTPS receiver origin builds absolute endpoints and trims trailing slashes',()=>{
 assert.deepEqual(taproReceiverConfig(' https://xauusd-tapro.example.workers.dev/// ',false),{
  enabled:true,origin:'https://xauusd-tapro.example.workers.dev',
  eventsUrl:'https://xauusd-tapro.example.workers.dev/api/tapro-events',
  streamUrl:'https://xauusd-tapro.example.workers.dev/api/tapro-events/stream',
 });
});

test('local dev keeps the same-origin receiver without a production fallback',()=>{
 assert.deepEqual(taproReceiverConfig(undefined,true),{
  enabled:true,origin:'',eventsUrl:'/api/tapro-events',streamUrl:'/api/tapro-events/stream',
 });
 assert.equal(taproReceiverConfig(undefined,false).enabled,false);
});

test('only a connected stream is labelled Live; polling stays Events',()=>{
 assert.equal(taproReceiverLabel('live'),'Live');
 assert.equal(taproReceiverLabel('events'),'Events');
 assert.equal(taproReceiverLabel('csv'),'CSV');
});
