<script setup lang="ts">
import { ref } from 'vue';
import BaseModal from '../BaseModal.vue';
import { AuthRequestError, useAuthStore } from '../../stores/authStore';

const emit = defineEmits<{
  close: [];
}>();

const authStore = useAuthStore();
const mode = ref<'login' | 'register'>('login');
const email = ref('');
const password = ref('');
const error = ref('');
const message = ref('');
const duplicateEmail = ref('');
const resending = ref(false);

async function submit() {
  error.value = '';
  message.value = '';
  duplicateEmail.value = '';
  if (!email.value || !password.value) {
    error.value = '请输入邮箱和密码';
    return;
  }
  try {
    if (mode.value === 'login') {
      await authStore.login(email.value, password.value);
      emit('close');
    } else {
      const result = await authStore.register(email.value, password.value, window.location.origin);
      if (result.emailAlreadyRegistered) {
        duplicateEmail.value = email.value;
        error.value = '该邮箱已被注册，请直接登录';
      } else if (result.requiresEmailConfirmation) {
        message.value = '注册成功，请查收验证邮件';
        mode.value = 'login';
      } else {
        emit('close');
      }
    }
  } catch (e) {
    // 仅展示 AuthRequestError 携带的中文文案；断网（TypeError）、JSON 解析等异常
    // 统一提示网络异常，避免把英文原始报错泄漏给用户
    error.value = e instanceof AuthRequestError ? e.message : '网络异常，请检查网络后重试';
  }
}

// 登录/注册模式双向切换并清理提示状态
function handleSwitchMode() {
  mode.value = mode.value === 'login' ? 'register' : 'login';
  error.value = '';
  message.value = '';
  duplicateEmail.value = '';
}

// 已注册邮箱场景：重新发送验证邮件（适用于注册过但邮箱未验证的账号）
async function handleResend() {
  if (!duplicateEmail.value) return;
  error.value = '';
  message.value = '';
  resending.value = true;
  try {
    await authStore.resendConfirmation(duplicateEmail.value, window.location.origin);
    message.value = '验证邮件已重新发送，请查收邮箱';
  } catch (e) {
    // 与提交逻辑一致：只透出中文提示，其余异常统一按网络异常处理
    error.value = e instanceof AuthRequestError ? e.message : '网络异常，请检查网络后重试';
  } finally {
    resending.value = false;
  }
}
</script>

<template>
  <BaseModal
    max-width="sm"
    body-class="p-6"
    overlay-close="double"
    show-close-button
    @close="emit('close')"
  >
    <h2 class="text-lg font-bold text-gray-800 mb-4">
      {{ mode === 'login' ? '登录' : '注册' }}
    </h2>

    <form class="space-y-4" @submit.prevent="submit">
      <div>
        <label class="block text-sm text-gray-600 mb-1">邮箱</label>
        <input
          v-model="email"
          type="email"
          class="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-400"
          placeholder="you@example.com"
        />
      </div>
      <div>
        <label class="block text-sm text-gray-600 mb-1">密码</label>
        <input
          v-model="password"
          type="password"
          class="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-400"
          placeholder="••••••••"
        />
      </div>

      <p v-if="error" class="text-sm text-red-600">{{ error }}</p>
      <p v-if="message" class="text-sm text-green-600">{{ message }}</p>
      <div v-if="duplicateEmail" class="flex items-center justify-between mt-1">
        <button
          type="button"
          :disabled="resending"
          class="text-sm text-amber-600 hover:underline disabled:opacity-50"
          @click="handleResend"
        >
          {{ resending ? '发送中…' : '重新发送验证邮件' }}
        </button>
        <button
          type="button"
          class="text-sm text-gray-500 hover:underline"
          @click="handleSwitchMode"
        >
          去登录
        </button>
      </div>

      <button
        type="submit"
        :disabled="authStore.loading"
        class="w-full py-2 bg-amber-500 text-white rounded-md hover:bg-amber-600 transition-colors font-medium disabled:opacity-50"
      >
        {{ authStore.loading ? '处理中…' : mode === 'login' ? '登录' : '注册' }}
      </button>
    </form>

    <p class="mt-4 text-center text-sm text-gray-500">
      {{ mode === 'login' ? '还没有账号？' : '已有账号？' }}
      <button type="button" class="text-amber-600 hover:underline" @click="handleSwitchMode">
        {{ mode === 'login' ? '去注册' : '去登录' }}
      </button>
    </p>
  </BaseModal>
</template>
