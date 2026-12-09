<script setup lang="ts">
/**
 * 只读预览抽屉外壳（2026-12-03）：宽度可拖拽 + 一键最大化 + 头部标题 + 底部操作槽。
 *
 * 概览页与搜索页共用同一套抽屉手感（同一默认宽度、同一最宽上限），
 * 内容各自实现，避免把三种预览的模板塞进一个巨型组件。
 *
 * 宽度状态留在本组件内部：切换标签页会重建实例，回到默认宽度是可接受的；
 * 同一次会话里连续看多条时宽度保持不变。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NButton, NDrawer, NDrawerContent } from 'naive-ui'

const props = withDefaults(defineProps<{
  show: boolean
  title?: string
  defaultWidth?: number
}>(), { title: '', defaultWidth: 760 })

const emit = defineEmits<{ (e: 'update:show', value: boolean): void }>()

const innerShow = computed({
  get: () => props.show,
  set: value => emit('update:show', value),
})

const drawerWidth = ref(props.defaultWidth)
const maximized = ref(false)
const viewportWidth = ref(window.innerWidth)
/** 最宽留 4% 给背景，避免整抽屉铺满后看不到"这是浮层" */
const maxWidth = computed(() => Math.max(560, Math.round(viewportWidth.value * 0.96)))

function onResize() {
  viewportWidth.value = window.innerWidth
  if (maximized.value) drawerWidth.value = maxWidth.value
}

function toggleMax() {
  maximized.value = !maximized.value
  drawerWidth.value = maximized.value ? maxWidth.value : props.defaultWidth
}

/** 换条目时把最大化退回默认宽度：上一条撑开的宽度不该串到下一条 */
function resetWidth() {
  maximized.value = false
  drawerWidth.value = props.defaultWidth
}

defineExpose({ resetWidth })

onMounted(() => window.addEventListener('resize', onResize))
onUnmounted(() => window.removeEventListener('resize', onResize))
</script>

<template>
  <n-drawer
    v-model:show="innerShow" v-model:width="drawerWidth" placement="right"
    resizable :default-width="defaultWidth" :min-width="520" :max-width="maxWidth"
  >
    <n-drawer-content :native-scrollbar="false" closable>
      <template #header>
        <div class="pv-head">
          <span class="pv-head-title" :title="title">{{ title }}</span>
          <n-button size="tiny" quaternary @click="toggleMax">
            {{ maximized ? '还原宽度' : '最大化' }}
          </n-button>
        </div>
      </template>

      <slot />

      <!-- 操作区放 footer：正文滚动时按钮固定可见，不用滚到底才能点 -->
      <template v-if="$slots.actions" #footer>
        <div class="pv-actions">
          <slot name="actions" />
        </div>
      </template>
    </n-drawer-content>
  </n-drawer>
</template>

<style scoped>
.pv-head {
  /* 关键：作为 naive header 里的 flex 子项，必须 flex-basis:0 + min-width:0。
     只写 width:100% 时 min-width:auto 会让长标题的 min-content 撑破 header，
     整个抽屉出现横向滚动条（标题里的长英文串最容易触发）。 */
  display: flex; align-items: center; gap: 10px;
  flex: 1 1 0%; min-width: 0;
}
.pv-head-title {
  flex: 1 1 0%; min-width: 0; max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.pv-head > :deep(.n-button) { flex: 0 0 auto; }
.pv-actions {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap; width: 100%;
}
</style>

<style>
/**
 * naive-ui 的 header 包裹层（.n-drawer-header__main）是 flex item 却没有 min-width:0，
 * 标题一旦不可断行（长英文串、带事务码的系统名），它的 automatic minimum size 会被
 * 撑成整串文本宽度，把整个抽屉推成横向滚动条（实测 760 宽的抽屉被 891 宽的标题撑到 941）。
 * 把这一层的最小尺寸归零，.pv-head-title 的 ellipsis 才真正生效。
 *
 * 这是第三方内部类，且 drawer 默认 teleport 到 body、scoped 的 :deep() 够不到，
 * 所以只能写全局。升级 naive-ui 后需复核一次。
 */
.n-drawer-header__main { min-width: 0; }
</style>
