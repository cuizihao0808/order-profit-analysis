import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ImportDialog from '../src/components/ImportDialog.vue'

const ModalStub = {
  props: ['show'],
  template: '<section v-if="show"><slot /></section>',
}

describe('import dialog', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('imports every new week, with or without a Listing file', async () => {
    const wrapper = mount(ImportDialog, {
      props: {
        showImportPanel: true,
        importLoading: false,
        importBusy: false,
        importScan: {
          unimported: [
            { weekId: '36周', listingFiles: ['listing.csv'] },
            { weekId: '37周', listingFiles: [] },
          ],
          imported: [],
        },
        importResult: null,
        resolvePanel: { show: false, busy: false, items: [], message: '' },
        resolveReady: false,
        shops: [],
      },
      global: {
        stubs: {
          Modal: ModalStub,
        },
      },
    })

    const allButton = wrapper.findAll('button').find((button) => button.text().trim() === '全部导入')
    await allButton.trigger('click')
    // Listing 表已不再需要：销量 / 库存每天从 MCP 拉
    expect(wrapper.emitted('import-weeks')).toEqual([[['36周', '37周']]])
  })
})