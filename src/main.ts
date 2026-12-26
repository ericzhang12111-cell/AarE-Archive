import './shared/rhineTheme.css'
import { mount } from 'svelte'
import App from './App.svelte'
import InterfaceRoot from './lib/style/InterfaceRoot.svelte'

mount(InterfaceRoot, { target: document.getElementById('app')!, props: { content: App } })
