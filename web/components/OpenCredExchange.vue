<!--
Copyright 2023 - 2026 California Department of Motor Vehicles
Copyright 2023 - 2026 Digital Bazaar, Inc.

SPDX-License-Identifier: BSD-3-Clause
-->

<template>
  <CadmvMainCard
    :title="t('exchangePageTitle', context.workflow.name)"
    :subtitle="subtitle"
    class="opencred-main-card column items-center q-pb-md">
    <div v-if="context.exchangeData?.state === 'complete'" />
    <div
      v-else-if="state.error">
      <ErrorView
        :title="state.error.title"
        :subtitle="state.error.subtitle"
        :message="state.error.message"
        :resettable="state.error.resettable && context.canReset !== false"
        @reset="handleResetExchange" />
    </div>
    <div
      v-else
      class="column items-center q-gutter-y-lg">
      <!-- Credential Query Summary -->
      <CredentialQuerySummary
        v-if="context.workflow.brand?.showQuerySummary ?? true"
        :workflow="context.workflow"
        :exchange-data="context.exchangeData || {}" />

      <!-- Connect Your Wallet Heading -->
      <p
        v-if="te('connectWalletHeading')"
        class="text-body1 text-weight-bold text-heading">
        {{t('connectWalletHeading')}}
      </p>

      <!-- Interaction-specific info and exchange status -->
      <WalletInteraction />

      <!-- Persistent switch control: opens the picker modal (generic label)
           when the picker is visible, or switches directly to the next
           connection option (destination label) when it is hidden. -->
      <div
        v-if="showSwitchControl"
        class="column items-center mt-4 mx-auto text-center">
        <a
          href="#"
          class="text-sm underline"
          @click.prevent="onSwitchControlClick">
          {{switchControlLabel}}
        </a>
      </div>
      <InteractionPickerModal
        v-if="pickerVisible"
        v-model="showInteractionPicker"
        :picker-entries="pickerEntries"
        :current-entry="activePickerEntry"
        :wallets-registry="WALLETS_REGISTRY"
        @select="onPickerSelect" />

      <!-- Explainer Video Link -->
      <div class="mt-2">
        <button
          v-if="te('qrExplainerText') &&
            context.workflow.brand?.explainerVideo?.id !== '' &&
            context.workflow.brand?.explainerVideo?.provider"
          :style="{color: context.workflow.brand?.primary}"
          class="underline"
          @click="showVideo = true">
          {{t('qrExplainerText')}}
        </button>
        <p
          v-if="t('qrFooterHelp')"
          class="mt-2 text-gray-900"
          v-html="t('qrFooterHelp')" />
      </div>

      <!-- Explainer Video Dialog -->
      <q-dialog
        v-model="showVideo">
        <q-card>
          <YouTubeVideo
            v-if="context.workflow.brand?.explainerVideo?.provider
              === 'youtube'"
            :id="context.workflow.brand.explainerVideo.id" />
          <q-card-actions
            align="right">
            <q-btn
              v-close-popup
              flat
              :label="t('close')" />
          </q-card-actions>
        </q-card>
      </q-dialog>

      <!-- Suggested Apps -->
      <SuggestedApps />

      <!-- Powered by OpenCred + Debug -->
      <div class="column items-center mt-4 mx-auto text-center">
        Powered by OpenCred
      </div>
    </div>

    <DebugDisplay />
  </CadmvMainCard>
</template>

<script setup>
import {computed, onMounted, onUnmounted, reactive, ref, watch} from 'vue';
import {
  nextPickerEntry, switchLinkDestinationLabel
} from '../utils/switch-link.js';
import {CadmvMainCard} from '@digitalbazaar/cadmv-ui';
import CredentialQuerySummary from './CredentialQuerySummary.vue';
import DebugDisplay from './DebugDisplay.vue';
import ErrorView from './ErrorView.vue';
import {httpClient} from '@digitalbazaar/http-client';
import InteractionPickerModal from './InteractionPickerModal.vue';
import QRCode from 'qrcode';
import {reportExchangeEvent} from '../utils/events.js';
import {resolveExchangeSubtitle} from '../utils/exchange-subtitle.js';
import SuggestedApps from './SuggestedApps.vue';
import {useExchange} from '../composables/useExchange.js';
import {usePickerReporting} from '../composables/usePickerReporting.js';
import {usePlatform} from '../composables/usePlatform.js';
import {useReactiveI18n} from '../composables/useReactiveI18n.js';
import {useWalletInteraction} from '../composables/useWalletInteraction.js';
import WalletInteraction from './WalletInteraction.vue';
import {WALLETS_REGISTRY} from '../../common/wallets/index.js';

defineProps({
  purpose: {
    type: String,
    default: 'verification',
    validator: value => ['verification', 'login'].includes(value)
  }
});

const {context, updateExchange} = useExchange();

if(!context) {
  throw new Error(
    'OpenCredExchange requires exchangeContext to be provided by parent ' +
    'component'
  );
}

const {t, te} = useReactiveI18n();
const {platform} = usePlatform();

// The page subtitle uses `exchangePageExplain` on desktop and the optional
// `exchangePageExplainMobile` on mobile when a deployment sets it.
const subtitle = computed(() => resolveExchangeSubtitle({
  t, isMobile: platform.value?.isMobile === true
}));

const {
  pickerEntries, activePickerEntry, handlePickerSelect
} = useWalletInteraction();

// The picker is visible when the deployment has not disabled it. The flag
// defaults to true (resolved in buildNewExchangeContextData), so an
// unconfigured deployment behaves exactly as before.
const pickerVisible = computed(() =>
  context.value?.workflow?.connectionPickerEnabled ?? true
);

// In switch mode (picker hidden) the control points at the next option;
// with fewer than two options it has no destination.
const switchDestination = computed(() =>
  nextPickerEntry(pickerEntries.value, activePickerEntry.value));

// The single persistent switch control renders whenever there is somewhere to
// go: with the picker visible, whenever more than one option exists (it opens
// the modal); with the picker hidden, whenever a switch destination exists.
// When only one option is viable there is no destination, so in switch mode the
// control has nothing to be and does not render — this is a control with
// nowhere to go, not count-based UI branching. The error-recovery "try another
// way" fallback is separate (WalletInteraction) and unaffected by this control.
const showSwitchControl = computed(() =>
  pickerVisible.value ?
    pickerEntries.value.length > 1 :
    switchDestination.value !== null
);

// Generic label when the control opens the modal; the destination option's
// label when it switches directly.
const switchControlLabel = computed(() =>
  pickerVisible.value ?
    t('interactionPicker_otherWaysLink') :
    switchLinkDestinationLabel({entry: switchDestination.value, t})
);

/**
 * Best-effort report of an interaction-picker funnel event. Reads the
 * exchange identifiers/token from the reactive exchange context.
 *
 * @param {string} type - Event type recognized by the server.
 * @param {object} [payload] - Non-personal fields (e.g. `{method}`).
 */
const reportInteractionEvent = (type, payload) => {
  const exchangeData = context.value?.exchangeData;
  if(!exchangeData) {
    return;
  }
  reportExchangeEvent({exchangeData, httpClient, type, payload});
};

const state = reactive({
  active: false,
  error: null,
  intervalId: null,
  statusCheckCount: 0
});

const showInteractionPicker = ref(false);
const showVideo = ref(false);

// Interaction-picker funnel reporting with the dismiss/select de-dup guard.
// Reads the currently-active method at call time; posts via the shared
// best-effort reporter.
const pickerReporting = usePickerReporting({
  reportEvent: reportInteractionEvent,
  getCurrentMethod: () => activePickerEntry.value?.method
});

/**
 * Handle a picker selection: report the transition (before the active entry
 * flips), then delegate to the interaction composable.
 *
 * @param {object} entry - The selected picker entry.
 */
const onPickerSelect = entry => {
  pickerReporting.onSelect(entry);
  handlePickerSelect(entry);
};

/**
 * Handle a click on the persistent switch control. With the picker visible it
 * opens the modal (reporting the open); with the picker hidden it switches
 * directly to the next option, reported as a method selection with the same
 * from/to shape the picker emits.
 */
const onSwitchControlClick = () => {
  if(pickerVisible.value) {
    pickerReporting.onOpen();
    showInteractionPicker.value = true;
    return;
  }
  const destination = switchDestination.value;
  if(destination) {
    onPickerSelect(destination);
  }
};

// A dismissal (backdrop/ESC) also closes the picker; the composable
// suppresses the dismiss report when the close followed a selection.
watch(showInteractionPicker, (isOpen, wasOpen) => {
  if(wasOpen && !isOpen) {
    pickerReporting.onClose();
  }
});

/**
 * Set state.error to the given error object, with defaults applied.
 *
 * @param {object} error - Error object to display.
 * @param {string} [error.title] - Error title.
 * @param {string} [error.message] - Error message.
 * @param {boolean} [error.resettable] - Whether the error can be reset.
 */
const handleError = error => {
  state.intervalId = clearInterval(state.intervalId);
  state.error = {
    title: error?.title || t('error_defaultTitle'),
    subtitle: error?.subtitle || t('error_defaultSubtitle'),
    message: error?.message || t('error_unexpectedMessage'),
    resettable: !!error?.resettable || false
  };
  state.active = false;
  state.statusCheckCount = 0;
};

const checkStatus = async () => {
  if(!context.value || !context.value.workflow?.clientId ||
    !context.value.exchangeData?.id) {
    return;
  }

  // Check client-side whether exchange has expired before polling.
  // `handleError` clears the polling interval, so this reports once per
  // exchange rather than on every tick.
  const expiresStr = context.value.exchangeData.expires;
  if(expiresStr && Date.now() >= new Date(expiresStr).getTime()) {
    reportInteractionEvent('exchange_expired');
    handleError({
      title: t('exchangeErrorTtlExpiredTitle'),
      subtitle: t('exchangeErrorTtlExpiredSubtitle'),
      message: t('exchangeErrorTtlExpired'),
      resettable: true
    });
    return;
  }

  if(state.error && state.intervalId) {
    state.intervalId = clearInterval(state.intervalId);
    return;
  }

  try {
    let exchange = {};
    ({
      data: {exchange}
    } = await httpClient.get(
      `/workflows/${context.value.workflow.clientId}/exchanges/` +
      `${context.value?.exchangeData?.id}`,
      {
        headers: {
          Authorization: `Bearer ${context.value.exchangeData.accessToken}`
        }
      }
    ));
    if(!Object.keys(exchange).length) {
      handleError({
        title: t('exchangeErrorTitle'),
        subtitle: t('exchangeErrorSubtitle'),
        message: t('exchangeStatus_checkError')
      });
      return;
    }
    if(context.value.exchangeData?.state != exchange.state) {
      state.statusCheckCount = 0;
    }
    updateExchange(exchange);

    if(exchange.state === 'complete') {
      state.intervalId = clearInterval(state.intervalId);
      state.active = false;
    } else if(exchange.state === 'active') {
      state.active = true;
    } else if(exchange.state === 'invalid') {
      handleError({
        title: t('exchangeErrorTitle'),
        subtitle: t('exchangeErrorSubtitle'),
        message: Object.values(exchange.variables.results ?? {})
          .filter(v => !!v.errors?.length)?.map(r => r.errors)
          .flat()
          .join(', ') ?? t('exchangeStatus_processError'),
        resettable: true
      });
    }

  } catch(e) {
    console.error('An error occurred while polling the endpoint:', e);
    handleError({
      title: t('error_defaultTitle'),
      message: t('exchangeStatus_checkError')
    });
  }

  state.statusCheckCount++;
};

const startStatusCheck = () => {
  state.statusCheckCount = 0;
  if(state.intervalId) {
    state.intervalId = clearInterval(state.intervalId);
  }
  state.intervalId = setInterval(checkStatus, 5000);
};

const handleResetExchange = async () => {
  if(context.value.canReset === false) {
    return;
  }
  state.active = true;

  try {
    const resetResult = await httpClient.post(
      `/workflows/${context.value.workflow.clientId}/exchanges/` +
    `${context.value.exchangeData.id}/reset`,
      {
        headers: {
          Authorization: `Bearer ${context.value.exchangeData.accessToken}`
        }
      }
    );
    const exchangeData = {
      ...resetResult.data
    };
    // Only generate QR code if OID4VP is available
    if(resetResult.data.OID4VP) {
      exchangeData.QR = await QRCode.toDataURL(resetResult.data.OID4VP);
    }
    context.value.exchangeData = exchangeData;
    state.error = null;
    startStatusCheck();
  } catch {
    handleError({
      title: t('error_defaultTitle'),
      message: t('exchangeStatus_resetError')
    });
    // Fall through to clear the active state after causing the error to display
  }

  state.active = false;
};

onMounted(async () => {
  setTimeout(checkStatus, 500);
  startStatusCheck();
});

onUnmounted(() => {
  if(state.intervalId) {
    state.intervalId = clearInterval(state.intervalId);
  }
});
</script>
