import { initDictionaries } from './part-03'
import { initReactRuntime } from './runtime'
import {
  PAGE_VIEWS,
  STAGE_ACTIONS,
  attentionRows,
  businessPointRows,
  filterLibraryEntries,
  filterLibraryTopic,
  filterRequirements,
  isTerminalStatus,
  libraryTopicDirectory,
  reliabilityRateTone,
  reliabilityVerdict,
  requirementFocus,
  searchScopeText,
  shortReqId,
  showsLegacyGateWarnings,
  stageActionsFor,
  stageStatuses,
  tasksForProgress,
  verificationAnomaly,
  verificationScenarioRows,
} from './part-01'
import {
  BuildStamp,
  actionRequest,
  actionSuccessKey,
  boardProjectLabel,
  shouldRenderSessionTail,
} from './part-03'
import { RequirementDetail } from './part-04'
import { apply } from './part-06'

export function install(require: (name: 'react') => typeof import('react')) {
  initReactRuntime(require)
  initDictionaries()
  return {
    name: 'forgeloop-board',
    inject: ['slots', 'locale', 'uiConversation'],
    apply,
    // 无浏览器视图测试的只读入口；宿主只消费 name/inject/apply。
    __components: { RequirementDetail, BuildStamp },
    __views: PAGE_VIEWS,
    __rules: {
      isTerminalStatus,
      filterRequirements,
      tasksForProgress,
      showsLegacyGateWarnings,
      searchScopeText,
      attentionRows,
      stageActionsFor,
      STAGE_ACTIONS,
      filterLibraryEntries,
      libraryTopicDirectory,
      filterLibraryTopic,
      businessPointRows,
      stageStatuses,
      verificationAnomaly,
      verificationScenarioRows,
      reliabilityVerdict,
      reliabilityRateTone,
      shortReqId,
      requirementFocus,
      boardProjectLabel,
      shouldRenderSessionTail,
    },
    __actions: { body: actionRequest, successKey: actionSuccessKey },
  }
}

window.__ModuleLoader__.load({
  id: 'forgeloop-dsh',
  factory(require) {
    return install(require)
  },
})
