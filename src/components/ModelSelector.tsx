import React from 'react';
import {
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Box,
  Tooltip,
  Typography,
  ListSubheader,
  Link,
} from '@mui/material';
import WhatshotIcon from '@mui/icons-material/Whatshot';
import { useProviderStore } from '../store/ProviderStore';
import {
  getLegacyBuiltInAttribution,
  getProviderAttribution,
  ProviderAttribution,
  ProviderMessageFormat,
  UserChatModel,
} from '../types/provider';
import { DEEPSEEK_PEAK_HOURS_UTC, DEEPSEEK_PEAK_MULTIPLIER } from '../constants';
import { formatCost } from '../utils/currency';
import { useAuthStore } from '../store/AuthStore';

export type ChatModel = UserChatModel;

function resolveModelFromSavedId(savedModelId: string | null, models: ChatModel[]): ChatModel | undefined {
  if (!savedModelId) return undefined;
  return models.find((m) => m.id === savedModelId) ?? models.find((m) => m.apiModelId === savedModelId);
}

export function isDeepSeekPeakHours(): boolean {
  const now = new Date();
  const utcDay = now.getUTCDay();
  // DeepSeek peak pricing only applies Monday–Friday; weekends are always off-peak.
  // Chinese public holidays are also off-peak but are not modelled here.
  if (utcDay === 0 || utcDay === 6) return false;
  const utcHour = now.getUTCHours();
  return DEEPSEEK_PEAK_HOURS_UTC.some((r) => utcHour >= r.start && utcHour < r.end);
}

export function getPeakMultiplier(model: ChatModel): number {
  if (model.providerId === 'builtin-deepseek' && isDeepSeekPeakHours()) {
    return DEEPSEEK_PEAK_MULTIPLIER;
  }
  return 1;
}

/**
 * Resolve the provider that currently owns a model. Falls back to the shipped
 * built-in alias map only when the configured provider is unavailable, so
 * persisted attribution stays authoritative.
 */
export function getProviderAttributionForModel(model: ChatModel): ProviderAttribution | null {
  return (
    getProviderAttribution(model.providerId, useProviderStore.getState().providers) ??
    getLegacyBuiltInAttribution(model.apiModelId)
  );
}

export function getProviderFormatForModel(model: ChatModel): ProviderMessageFormat {
  return getProviderAttributionForModel(model)?.providerFormat ?? 'openai';
}

/**
 * DeepSeek is the only provider with time-of-day pricing in this app. Return
 * undefined for other providers so exports do not imply peak pricing exists.
 */
export function getRecordedPeakMultiplier(model: ChatModel): number | undefined {
  return model.providerId === 'builtin-deepseek' ? getPeakMultiplier(model) : undefined;
}

/**
 * Cost calculation is format-aware because the two usage conventions differ:
 * OpenAI prompt/input tokens include cached tokens, while Anthropic
 * `input_tokens` excludes both cache reads and cache creation.
 */
export function calculateCostUSD(
  model: ChatModel,
  prompt: number,
  completion: number,
  promptDetails?: { cached_tokens?: number; cache_creation_tokens?: number },
  peakMultiplier?: number,
  providerFormat: ProviderMessageFormat = 'openai',
): number {
  const cachedTokens = promptDetails?.cached_tokens ?? 0;
  const cacheCreationTokens = promptDetails?.cache_creation_tokens ?? 0;
  const regularPromptTokens =
    providerFormat === 'anthropic' ? Math.max(0, prompt) : Math.max(0, prompt - cachedTokens - cacheCreationTokens);
  const multiplier = peakMultiplier ?? 1;
  return (
    (regularPromptTokens / 1_000_000) * model.input * multiplier +
    (cachedTokens / 1_000_000) * model.cachedInput * multiplier +
    (cacheCreationTokens / 1_000_000) * model.input * 1.25 * multiplier +
    (completion / 1_000_000) * model.output * multiplier
  );
}

interface Props {
  selectedModel: ChatModel;
  onChange: (model: ChatModel) => void;
  /** `compact` renders a borderless, label-less picker for toolbars such as the chat header. */
  variant?: 'outlined' | 'compact';
}

const ModelSelector: React.FC<Props> = ({ selectedModel, onChange, variant = 'outlined' }) => {
  const compact = variant === 'compact';
  const sortedModels = useSortedAvailableModels();
  const { models, providers } = useProviderStore();
  const currency = useAuthStore((s) => s.currency);

  const selectedStillAvailable = sortedModels.some((m) => m.id === selectedModel.id);
  const selectValue = selectedStillAvailable ? selectedModel.id : '';

  const groups: { providerId: string; name: string; models: ChatModel[] }[] = [];
  let currentGroup: { providerId: string; name: string; models: ChatModel[] } | undefined;
  for (const m of sortedModels) {
    const provider = providers.find((p) => p.id === m.providerId);
    if (currentGroup && currentGroup.providerId === m.providerId) {
      currentGroup.models.push(m);
    } else {
      currentGroup = { providerId: m.providerId, name: provider?.name ?? m.providerId, models: [m] };
      groups.push(currentGroup);
    }
  }

  React.useEffect(() => {
    if (!selectedStillAvailable && sortedModels.length > 0) {
      onChange(sortedModels[0]);
    }
  }, [selectedStillAvailable, sortedModels, onChange]);

  if (sortedModels.length === 0) {
    if (compact) {
      return (
        <Link
          href="#/settings"
          variant="body2"
          underline="hover"
          color="text.secondary"
          noWrap>
          Add an API key in Settings
        </Link>
      );
    }
    return (
      <Typography
        color="text.secondary"
        variant="body2"
        mt={2}>
        No models available. Please add a provider API key in the settings.
      </Typography>
    );
  }

  return (
    <FormControl
      fullWidth={!compact}
      variant={compact ? 'standard' : 'outlined'}
      size="small"
      sx={compact ? { minWidth: 0, maxWidth: { xs: 180, sm: 280 } } : undefined}>
      {!compact && <InputLabel>Model</InputLabel>}
      <Select
        value={selectValue}
        onChange={(e): void => {
          const selected = models.find((m) => m.id === e.target.value);
          if (selected) onChange(selected);
        }}
        label={compact ? undefined : 'Model'}
        disableUnderline={compact}
        inputProps={compact ? { 'aria-label': 'Model' } : undefined}
        sx={
          compact
            ? {
                fontSize: '0.85rem',
                color: 'text.secondary',
                borderRadius: 1.5,
                px: 1,
                transition: 'background-color 0.15s',
                '&:hover': { bgcolor: 'action.hover' },
                '& .MuiSelect-select': { py: 0.5, pr: '24px !important', bgcolor: 'transparent !important' },
              }
            : undefined
        }
        renderValue={(selected): React.ReactNode => {
          const model = models.find((m) => m.id === selected);
          const label = model ? model.label : selected;
          if (!compact || !model || !isDeepSeekPeakHours() || model.providerId !== 'builtin-deepseek') return label;
          return (
            <Box
              component="span"
              sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
              <Tooltip title="DeepSeek peak hours — 2x pricing">
                <WhatshotIcon sx={{ fontSize: 14, color: 'warning.main' }} />
              </Tooltip>
              {label}
            </Box>
          );
        }}>
        {groups.flatMap((group) => [
          <ListSubheader
            key={`header-${group.providerId}`}
            sx={{
              lineHeight: '28px',
              fontWeight: 'bold',
              fontSize: '0.7rem',
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: 'primary.main',
              bgcolor: 'transparent',
            }}>
            {group.name}
          </ListSubheader>,
          ...group.models.map((m) => (
            <MenuItem
              key={m.id}
              value={m.id}>
              <Box
                display="flex"
                justifyContent="space-between"
                width="100%"
                alignItems="center"
                gap={2}>
                <Typography sx={{ lineHeight: 1.2 }}>{m.label}</Typography>
                <Box
                  display="flex"
                  alignItems="center"
                  gap={0.5}
                  flexShrink={0}
                  whiteSpace="nowrap">
                  {isDeepSeekPeakHours() && m.providerId === 'builtin-deepseek' && (
                    <Tooltip title="DeepSeek peak hours — 2x pricing">
                      <WhatshotIcon sx={{ fontSize: 14, color: 'warning.main', display: 'flex' }} />
                    </Tooltip>
                  )}
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ lineHeight: 1 }}>
                    {`${formatCost(m.input, currency, 0)} | ${formatCost(m.output, currency, 0)} / 1M`}
                  </Typography>
                </Box>
              </Box>
            </MenuItem>
          )),
        ])}
      </Select>
    </FormControl>
  );
};

export default ModelSelector;

export function useSortedAvailableModels(): ChatModel[] {
  const { getAvailableModels } = useProviderStore();
  return getAvailableModels();
}

export function getDefaultModel(): ChatModel {
  const { models } = useProviderStore.getState();
  const available = getAvailableModels();
  const availableIds = new Set(available.map((m) => m.id));
  const savedModelId = localStorage.getItem('athena_selected_model');
  const saved = resolveModelFromSavedId(savedModelId, models);

  if (saved && availableIds.has(saved.id)) {
    return saved;
  }

  const fallback: ChatModel = available[0] ?? models[0];
  localStorage.setItem('athena_selected_model', fallback.id);
  return fallback;
}

export function getDefaultTopicNameModel(): ChatModel {
  const available = getAvailableModels();
  const { models } = useProviderStore.getState();
  const bestModel = available.find((m) => m.apiModelId.includes('nano') || m.apiModelId.includes('flash'));
  return bestModel ?? (available.length > 0 ? available[0] : models[0]);
}

export function getQuestionGenModel(): ChatModel {
  const available = getAvailableModels();
  if (available.length === 0) {
    return getDefaultModel();
  }
  const fastModel = available.find((m) => m.apiModelId.includes('flash') || m.apiModelId.includes('nano'));
  return fastModel ?? getDefaultModel();
}

/** Returns all models whose provider has a configured API key, sorted by provider and name. */
export function getAvailableModels(): ChatModel[] {
  return useProviderStore.getState().getAvailableModels();
}

/** Look up a model by its API model ID string (e.g. "gpt-5.4-nano").
 * Falls back to displaying the raw ID if not found (handles historical messages). */
export function getModelByApiId(apiModelId: string): ChatModel | undefined {
  return useProviderStore.getState().models.find((m) => m.apiModelId === apiModelId);
}
