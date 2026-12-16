// A page with nothing but one plugin in it: what the player does around a plugin, in its smallest form.
// A test driver works it through `__H__` (README, "The harness").
import { mount } from '@skathi-native/runtime/svelte';
import { gc } from 'skathi:runtime';
import '../../../app/src/app.css';
import Harness from './Harness.svelte';
import { harness } from './plugin-host.svelte';

Object.assign(globalThis, { __H__: harness, __GC__: gc });
mount(Harness);
