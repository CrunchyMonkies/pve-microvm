/*
 * pve-microvm — proxmod frontend extension
 *
 * Installed to /usr/share/proxmod/www/pve-microvm.js and named in
 * conf/50-pve-microvm.conf. proxmod concatenates it into /proxmod/loader.js,
 * which the index page loads immediately before the inline block that calls
 * Ext.onReady. At that point every PVE.* and Proxmox.* class exists and no
 * ready handler has run yet — so overriding a class here is guaranteed to be
 * in place before the workspace is built. There is nothing to wait for and
 * nothing to poll.
 *
 * What this adds:
 *   1. A ⚡ bolt icon for microvm-tagged guests in the resource tree
 *   2. 'microvm' in the machine-type dropdown, wizard and edit dialog
 *   3. Hiding of hardware and options microvm cannot express
 *   4. An xterm.js serial console instead of noVNC
 *   5. A "Create µVM" dialog that POSTs to the extension's own API
 *   6. A per-node MicroVM tab reporting whether support is actually in place
 */
(function () {
    // Deliberately NOT in strict mode, and the directive must not appear
    // anywhere in this file. ExtJS resolves callParent through
    // Function.caller, which V8 reports as null for a strict caller, and
    // strictness is inherited by every function nested inside. A strict
    // override throws "Cannot read properties of null (reading 'apply')" on
    // the first callParent, and the panel never builds.

    if (typeof Proxmod === 'undefined' || !Proxmod.ui) {
        return;
    }

    var EXT = 'microvm';

    // ── Styles ──────────────────────────────────────────────────────
    //
    // proxmod serves .js only, so the stylesheet lives here. This is not a
    // loss: the old ui/pve-microvm.css was installed to
    // /usr/share/pve-manager/css and no <link> was ever emitted for it, so it
    // had never once been loaded in a browser.

    Proxmod.ui.addStyle(EXT, [
        /* Tag badge. proxmox-tag-microvm is PVE's own class, derived from the */
        /* tag text, so it is not ours to rename. */
        '.proxmox-tags-full .proxmox-tag-microvm,',
        '.proxmox-tags-dense .proxmox-tag-microvm {',
        '    background-color: #f59e0b !important;',
        '    color: white !important;',
        '    font-weight: bold;',
        '}',
        /* Resource tree / grid icon: fa-bolt, amber, shaded by run state. */
        '.x-tree-icon-custom.proxmod-microvm-icon:before,',
        '.x-grid-icon-custom.proxmod-microvm-icon:before {',
        '    content: "\\f0e7" !important;',
        '}',
        '.x-tree-icon-custom.proxmod-microvm-icon,',
        '.x-grid-icon-custom.proxmod-microvm-icon {',
        '    color: #f59e0b !important;',
        '}',
        '.x-tree-icon-custom.proxmod-microvm-icon.running,',
        '.x-grid-icon-custom.proxmod-microvm-icon.running {',
        '    color: #d97706 !important;',
        '}',
        '.x-tree-icon-custom.proxmod-microvm-icon.stopped,',
        '.x-grid-icon-custom.proxmod-microvm-icon.stopped {',
        '    color: #fcd34d !important;',
        '}',
        '.x-tree-icon-custom.proxmod-microvm-icon.template,',
        '.x-grid-icon-custom.proxmod-microvm-icon.template {',
        '    color: #fbbf24 !important;',
        '    opacity: 0.8;',
        '}',
        /* Info banner. */
        '.proxmod-microvm-banner {',
        '    background: linear-gradient(135deg, #f59e0b 0%, #b45309 100%);',
        '    color: white;',
        '    padding: 6px 14px;',
        '    border-radius: 4px;',
        '    font-size: 12px;',
        '    font-weight: 600;',
        '    margin-bottom: 10px;',
        '    display: inline-flex;',
        '    align-items: center;',
        '    gap: 6px;',
        '}',
        '.proxmod-microvm-banner.proxmod-microvm-bad {',
        '    background: linear-gradient(135deg, #d9534f 0%, #7f1d1d 100%);',
        '}',
        '.proxmod-microvm-banner .fa { font-size: 14px; }',
        /* Menu entries for hardware microvm cannot carry. */
        '.proxmod-microvm-disabled {',
        '    opacity: 0.35;',
        '    pointer-events: none;',
        '}',
        '.proxmod-microvm-disabled .x-menu-item-text::after {',
        '    content: " (n/a)";',
        '    font-style: italic;',
        '    font-size: 0.85em;',
        '    color: #999;',
        '}',
        /* Chip in the guest title bar. */
        '.proxmod-microvm-chip {',
        '    display: inline-block;',
        '    background-color: #f59e0b;',
        '    color: white;',
        '    padding: 1px 8px;',
        '    border-radius: 10px;',
        '    font-size: 11px;',
        '    font-weight: 600;',
        '    margin-left: 8px;',
        '    vertical-align: middle;',
        '}',
        /* Status tab. */
        '.proxmod-microvm-table {',
        '    border-collapse: collapse;',
        '    margin-bottom: 14px;',
        '}',
        '.proxmod-microvm-table td {',
        '    padding: 3px 18px 3px 0;',
        '    vertical-align: top;',
        '}',
        '.proxmod-microvm-table td.proxmod-microvm-key {',
        '    font-weight: 600;',
        '}',
        '.proxmod-microvm-ok { color: #21BF4B; }',
        '.proxmod-microvm-bad { color: #d9534f; font-weight: 600; }',
        '.proxmod-microvm-mono {',
        '    font-family: monospace;',
        '    font-size: 12px;',
        '}',
        /* Dark theme. */
        '.pve-dark .proxmod-microvm-banner {',
        '    background: linear-gradient(135deg, #d97706 0%, #92400e 100%);',
        '}',
        '.pve-dark .proxmod-microvm-chip {',
        '    background-color: #d97706;',
        '}',
        /* Create µVM button in the header toolbar. */
        '.proxmod-microvm-btn { color: #f59e0b !important; }',
    ].join('\n'));

    // ── Helpers ─────────────────────────────────────────────────────

    function isMicrovmConfig(conf) {
        if (!conf) {
            return false;
        }
        var machine = conf.machine || (conf.data && conf.data.machine) || '';
        return String(machine).indexOf('microvm') >= 0;
    }

    function hasMicrovmTag(record) {
        if (!record) {
            return false;
        }
        var tags = record.tags || '';
        if (typeof tags === 'string') {
            tags = tags.split(/[;,]/);
        }
        return Ext.Array.some(tags, function (t) {
            return String(t).trim().toLowerCase() === 'microvm';
        });
    }

    // Fields the create wizard hides once microvm is chosen.
    var HIDDEN_FIELDS = ['bios', 'efidisk0', 'tpmstate0', 'tablet', 'audio0'];

    // Hardware rows microvm has no bus for.
    var HIDDEN_HW_KEYS = [
        'bios', 'efidisk0', 'tpmstate0', 'tablet', 'audio0',
        'usb0', 'usb1', 'usb2', 'usb3', 'usb4',
        'hostpci0', 'hostpci1', 'hostpci2', 'hostpci3',
    ];

    var OCI_IMAGES = [
        ['alpine:3.21', 'Alpine 3.21 (3 MB)'],
        ['debian:trixie-slim', 'Debian Trixie Slim (28 MB)'],
        ['ubuntu:24.04', 'Ubuntu 24.04 (28 MB)'],
        ['fedora:41', 'Fedora 41 (57 MB)'],
        ['rockylinux:9-minimal', 'Rocky Linux 9 Minimal (44 MB)'],
        ['almalinux:9-minimal', 'Alma Linux 9 Minimal (34 MB)'],
        ['amazonlinux:2023', 'Amazon Linux 2023 (52 MB)'],
        ['oraclelinux:9-slim', 'Oracle Linux 9 Slim (45 MB)'],
        ['redhat/ubi9-minimal', 'Red Hat UBI 9 Minimal (38 MB)'],
        ['redhat/ubi9-micro', 'Red Hat UBI 9 Micro (6 MB)'],
        ['photon:5.0', 'VMware Photon 5.0 (15 MB)'],
        ['mcr.microsoft.com/azurelinux/base/core:3.0', 'Azure Linux 3.0 (30 MB)'],
        ['openwrt', 'OpenWrt 25.12.2 (13 MB, router OS, q35)'],
        ['opnsense', 'OPNsense 25.1 (500 MB, FreeBSD firewall, q35)'],
        ['9front', '9Front / Plan 9 (239 MB, q35)'],
        ['osv', 'OSv unikernel (2.5 MB, q35)'],
        ['smolbsd', 'SmolBSD (20 MB, NetBSD, 31ms boot)'],
    ];

    var PROFILES = [
        ['minimal', 'Minimal (shell only, no services)'],
        ['standard', 'Standard (SSH + guest agent, no Docker)'],
        ['full', 'Full (SSH + agent + Docker)'],
    ];

    // ── The Create µVM dialog ───────────────────────────────────────

    Ext.define('PveMicrovm.CreateWindow', {
        extend: 'Ext.window.Window',
        alias: 'widget.pveMicrovmCreate',

        title: '⚡ ' + gettext('Create') + ' µVM',
        width: 540,
        modal: true,
        layout: 'fit',

        // Preselected node; may be undefined, in which case the selector
        // starts empty and the operator picks one.
        nodename: undefined,

        submit: function () {
            var me = this;
            var form = me.down('form').getForm();

            if (!form.isValid()) {
                return;
            }

            var values = form.getValues();
            var node = values.node;
            delete values.node;

            var params = {};
            Ext.Object.each(values, function (key, value) {
                if (value !== '' && value !== null && value !== undefined) {
                    params[key] = value;
                }
            });

            // Every one of these is declared in the endpoint's schema, so PVE
            // validates and untaints them before pve-microvm-template ever
            // sees them, and run_command is given a list. The old build of
            // this dialog concatenated the same values into a shell string and
            // opened it in a root console.
            Proxmod.api.post(EXT, 'template', {
                node: node,
                params: params,
                waitMsgTarget: me,
                success: function (response) {
                    var upid = response.result.data;
                    me.close();
                    if (Ext.ClassManager.get('Proxmox.window.TaskViewer')) {
                        Ext.create('Proxmox.window.TaskViewer', { upid: upid }).show();
                    } else {
                        Ext.Msg.alert(
                            gettext('Task'),
                            Ext.String.htmlEncode(String(upid)));
                    }
                },
            });
        },

        initComponent: function () {
            var me = this;

            Ext.apply(me, {
                items: [{
                    xtype: 'form',
                    border: false,
                    bodyPadding: 15,
                    fieldDefaults: { anchor: '100%', labelWidth: 130 },
                    items: [
                        {
                            xtype: 'displayfield',
                            hideLabel: true,
                            value: '<div class="proxmod-microvm-banner">'
                                + '<i class="fa fa-bolt"></i> '
                                + Ext.String.htmlEncode(
                                    'Create a microvm template from an OCI container image')
                                + '</div>',
                        },
                        {
                            xtype: 'pveNodeSelector',
                            name: 'node',
                            fieldLabel: gettext('Node'),
                            value: me.nodename,
                            allowBlank: false,
                        },
                        {
                            xtype: 'numberfield',
                            name: 'vmid',
                            fieldLabel: gettext('VM ID'),
                            minValue: 100,
                            maxValue: 999999999,
                            allowBlank: false,
                        },
                        {
                            xtype: 'textfield',
                            name: 'name',
                            fieldLabel: gettext('Name'),
                            value: 'microvm',
                            vtype: 'DnsName',
                            allowBlank: false,
                        },
                        {
                            xtype: 'combobox',
                            name: 'image',
                            fieldLabel: 'OCI ' + gettext('Image'),
                            store: OCI_IMAGES,
                            queryMode: 'local',
                            editable: true,
                            forceSelection: false,
                            value: 'debian:trixie-slim',
                            emptyText: 'e.g. alpine:3.21 or myregistry.io/myimage:tag',
                            allowBlank: false,
                            // Mirrors the endpoint's pattern, so a rejected
                            // value is caught here rather than as a 400.
                            regex: /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/,
                            regexText: gettext('Invalid image reference'),
                            maxLength: 255,
                        },
                        {
                            xtype: 'pveStorageSelector',
                            name: 'storage',
                            fieldLabel: gettext('Storage'),
                            nodename: me.nodename,
                            storageContent: 'images',
                            allowBlank: false,
                        },
                        {
                            xtype: 'numberfield',
                            name: 'memory',
                            fieldLabel: gettext('Memory') + ' (MiB)',
                            value: 256,
                            minValue: 64,
                            maxValue: 65536,
                            step: 64,
                            allowBlank: false,
                        },
                        {
                            xtype: 'textfield',
                            name: 'disksize',
                            fieldLabel: gettext('Disk size'),
                            value: '2G',
                            emptyText: 'e.g. 1G, 2G, 512M',
                            allowBlank: false,
                            regex: /^[0-9]+[KMGTkmgt]?$/,
                            regexText: gettext('Invalid size'),
                        },
                        {
                            xtype: 'combobox',
                            name: 'profile',
                            fieldLabel: gettext('Profile'),
                            store: PROFILES,
                            queryMode: 'local',
                            editable: false,
                            value: 'standard',
                            allowBlank: false,
                        },
                        {
                            xtype: 'numberfield',
                            name: 'cores',
                            fieldLabel: gettext('Cores'),
                            value: 1,
                            minValue: 1,
                            maxValue: 128,
                            allowBlank: false,
                        },
                    ],
                    buttons: [
                        {
                            text: gettext('Create'),
                            iconCls: 'fa fa-bolt',
                            formBind: true,
                            handler: function () {
                                me.submit();
                            },
                        },
                        {
                            text: gettext('Cancel'),
                            handler: function () {
                                me.close();
                            },
                        },
                    ],
                }],
            });

            me.callParent();

            var nodeField = me.down('[name=node]');
            var storageField = me.down('[name=storage]');

            if (nodeField && storageField) {
                nodeField.on('change', function (field, value) {
                    Proxmod.guard('microvm storage selector', function () {
                        if (storageField.setNodename) {
                            storageField.setNodename(value);
                        }
                    });
                });
            }

            // A suggested VMID, not a reserved one — /cluster/nextid is
            // advisory and the create can still collide. Failing to fetch it
            // leaves the field empty rather than guessing a number that is
            // probably taken.
            Proxmox.Utils.API2Request({
                url: '/cluster/nextid',
                method: 'GET',
                success: function (response) {
                    Proxmod.guard('microvm nextid', function () {
                        var field = me.down('[name=vmid]');
                        if (field && !me.isDestroyed) {
                            field.setValue(response.result.data);
                        }
                    });
                },
                failure: function () {
                    Proxmod.log.warn('could not fetch /cluster/nextid');
                },
            });
        },
    });

    function openCreateWindow(nodename) {
        Ext.create('PveMicrovm.CreateWindow', { nodename: nodename }).show();
    }

    // ── The per-node MicroVM tab ────────────────────────────────────

    Ext.define('PveMicrovm.StatusView', {
        extend: 'Ext.panel.Panel',
        alias: 'widget.pveMicrovmStatus',

        scrollable: true,
        bodyPadding: 15,
        border: false,

        // Every value below arrives over the network. ExtJS renders a template
        // as HTML, so each one goes through the htmlEncode filter — numbers
        // and booleans included.
        tpl: new Ext.XTemplate(
            '<div class="proxmod-microvm-banner',
            '<tpl if="!healthy"> proxmod-microvm-bad</tpl>',
            '"><i class="fa fa-bolt"></i> ',
            '<tpl if="healthy">',
            'microvm support is active on {node:htmlEncode}',
            '<tpl else>',
            'microvm support is NOT fully in place on {node:htmlEncode}',
            '</tpl>',
            '</div>',
            '<table class="proxmod-microvm-table">',
            '<tr><td class="proxmod-microvm-key">Extension version</td>',
            '<td>{extension_version:htmlEncode}</td></tr>',
            '<tr><td class="proxmod-microvm-key">Command builder</td>',
            '<tpl if="module_loaded">',
            '<td class="proxmod-microvm-ok">loaded',
            '<tpl if="module_version"> ({module_version:htmlEncode})</tpl>',
            '</td>',
            '<tpl else>',
            '<td class="proxmod-microvm-bad">not loaded in this daemon</td>',
            '</tpl>',
            '</tr>',
            '</table>',
            '<b>Patches</b>',
            '<table class="proxmod-microvm-table">',
            '<tpl for="patches">',
            '<tr><td class="proxmod-microvm-key">{id:htmlEncode}</td>',
            '<td class="proxmod-microvm-mono">{target:htmlEncode}</td>',
            '<tpl if="present">',
            '<td class="proxmod-microvm-ok">applied</td>',
            '<tpl else>',
            '<td class="proxmod-microvm-bad">missing</td>',
            '</tpl>',
            '</tr>',
            '</tpl>',
            '</table>',
            '<tpl if="!healthy">',
            '<p>Run <span class="proxmod-microvm-mono">proxmodctl patch converge</span>',
            ' on this node, then restart <span class="proxmod-microvm-mono">pvedaemon</span>.</p>',
            '</tpl>'),

        reload: function () {
            var me = this;

            Proxmod.api.get(EXT, 'status', {
                node: me.nodename,
                waitMsgTarget: me,
                success: function (response) {
                    Proxmod.guard('microvm status render', function () {
                        if (!me.isDestroyed) {
                            me.update(response.result.data);
                        }
                    });
                },
            });
        },

        initComponent: function () {
            var me = this;

            Ext.apply(me, {
                tbar: [
                    {
                        text: gettext('Reload'),
                        iconCls: 'fa fa-refresh',
                        handler: function () {
                            me.reload();
                        },
                    },
                    '->',
                    {
                        text: gettext('Create') + ' µVM',
                        iconCls: 'fa fa-bolt proxmod-microvm-btn',
                        handler: function () {
                            openCreateWindow(me.nodename);
                        },
                    },
                ],
            });

            me.callParent();

            me.on('activate', function () {
                me.reload();
            });
            me.reload();
        },
    });

    Proxmod.ui.addNodeTab({
        ext: EXT,
        xtype: 'pveMicrovmStatus',
        title: 'MicroVM',
        iconCls: 'fa fa-bolt',
    });

    // ── 1. Resource tree icon ───────────────────────────────────────
    //
    // get_object_icon_class is a plain function on a namespace object, not a
    // class member, so there is no override to define — a wrap is the only
    // form available. It must never throw: it is called for every row of the
    // resource tree on every refresh.

    if (PVE.Utils && PVE.Utils.get_object_icon_class) {
        var origGetIconClass = PVE.Utils.get_object_icon_class;
        PVE.Utils.get_object_icon_class = function (type, record) {
            var cls = origGetIconClass.call(this, type, record);
            var extra = Proxmod.guard('microvm icon class', function () {
                if (type === 'qemu' && record && hasMicrovmTag(record)) {
                    return ' proxmod-microvm-icon';
                }
                return '';
            });
            return cls + (extra || '');
        };
    }

    // ── 2. Machine type dropdown ────────────────────────────────────

    if (Ext.ClassManager.get('PVE.qemu.MachineInputPanel')) {
        Ext.define('PveMicrovm.MachineInputPanelOverride', {
            override: 'PVE.qemu.MachineInputPanel',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm machine input panel', function () {
                    var combo = me.down('[name=machine]');
                    if (!combo) {
                        return;
                    }

                    if (combo.store) {
                        var found = false;
                        combo.store.each(function (rec) {
                            if (rec.get('value') === 'microvm') {
                                found = true;
                            }
                        });
                        if (!found) {
                            combo.store.add({ value: 'microvm', text: 'microvm ⚡' });
                        }
                    }

                    // viommu and the +pveN version selector mean nothing on
                    // microvm — it has no IOMMU and no versioned machine type.
                    combo.on('change', function (field, val) {
                        Proxmod.guard('microvm machine change', function () {
                            var micro = val === 'microvm';
                            Ext.Array.each(['viommu', 'version'], function (n) {
                                var f = me.down('[name=' + n + ']');
                                if (f) {
                                    f.setHidden(micro);
                                    f.setDisabled(micro);
                                }
                            });
                        });
                    });
                });
            },
        });
    }

    // ── 3. Create wizard ────────────────────────────────────────────

    if (Ext.ClassManager.get('PVE.qemu.CreateWizard')) {
        Ext.define('PveMicrovm.CreateWizardOverride', {
            override: 'PVE.qemu.CreateWizard',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm create wizard', function () {
                    me.on('afterrender', function () {
                        Proxmod.guard('microvm wizard afterrender', function () {
                            var machineCombo = me.down('[name=machine]');
                            if (!machineCombo) {
                                return;
                            }

                            machineCombo.on('change', function (field, value) {
                                Proxmod.guard('microvm wizard machine change', function () {
                                    var isMicrovm = value === 'microvm';

                                    Ext.Array.each(HIDDEN_FIELDS, function (name) {
                                        var f = me.down('[name=' + name + ']');
                                        if (f) {
                                            f.setHidden(isMicrovm);
                                            f.setDisabled(isMicrovm);
                                        }
                                    });

                                    if (!isMicrovm) {
                                        return;
                                    }

                                    // microvm has no VGA device at all; the
                                    // console is the serial port.
                                    var vgaCombo = me.down('[name=vga]');
                                    if (vgaCombo) {
                                        vgaCombo.setValue('serial0');
                                    }

                                    var serialField = me.down('[name=serial0]');
                                    if (serialField) {
                                        serialField.setValue('socket');
                                    }

                                    var agentField = me.down('[name=agent]');
                                    if (agentField) {
                                        agentField.setValue(1);
                                    }

                                    var memField = me.down('[name=memory]');
                                    if (memField
                                        && (!memField.getValue() || memField.getValue() >= 2048)) {
                                        memField.setValue(256);
                                    }
                                });
                            });
                        });
                    });
                });
            },
        });
    }

    // ── 4. Hardware view ────────────────────────────────────────────

    if (Ext.ClassManager.get('PVE.qemu.HardwareView')) {
        Ext.define('PveMicrovm.HardwareViewOverride', {
            override: 'PVE.qemu.HardwareView',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm hardware view', function () {
                    var applyMicrovmFilter = function () {
                        Proxmod.guard('microvm hardware filter', function () {
                            var store = me.getStore();
                            if (!store) {
                                return;
                            }

                            var machineRec = store.findRecord('key', 'machine');
                            if (!machineRec) {
                                return;
                            }

                            var machineVal = machineRec.get('value') || '';
                            if (String(machineVal).indexOf('microvm') < 0) {
                                return;
                            }

                            me.isMicrovm = true;

                            // Hidden by style, not by store.filterBy: a
                            // filtered store breaks the Remove button and
                            // every other operation that indexes the store.
                            var gridView = me.getView();
                            if (gridView) {
                                store.each(function (rec) {
                                    var key = rec.get('key');
                                    if (!key) {
                                        return;
                                    }
                                    var hide = Ext.Array.contains(HIDDEN_HW_KEYS, key)
                                        || (/^usb\d+$/).test(key)
                                        || (/^hostpci\d+$/).test(key);
                                    if (!hide) {
                                        return;
                                    }
                                    var rowNode = gridView.getNode(rec);
                                    if (rowNode) {
                                        rowNode.style.display = 'none';
                                    }
                                });
                            }

                            // The Add menu is addressed by its own cls, not
                            // by the button's label, which is translated.
                            if (!me.microvmMenuDisabled) {
                                var addMenu = me.down('menu[cls~=pve-add-hw-menu]');
                                if (addMenu) {
                                    me.microvmMenuDisabled = true;
                                    addMenu.items.each(function (item) {
                                        var t = String(item.text || '').toLowerCase();
                                        if (!(/usb|audio|pci|efi|tpm/).test(t)) {
                                            return;
                                        }
                                        item.addCls('proxmod-microvm-disabled');
                                        item.setDisabled(true);
                                        item.setTooltip(
                                            gettext('Not supported on microvm'));
                                    });
                                }
                            }

                            if (!me.microvmBannerAdded) {
                                me.microvmBannerAdded = true;
                                var banner = document.createElement('div');
                                banner.className = 'proxmod-microvm-banner';
                                banner.innerHTML = '<i class="fa fa-bolt"></i> '
                                    + 'microvm — some hardware options are hidden'
                                    + ' (no USB, PCI passthrough, BIOS, EFI, TPM, audio)';
                                var el = me.getEl();
                                if (el && el.dom) {
                                    el.dom.insertBefore(banner, el.dom.firstChild);
                                }
                            }
                        });
                    };

                    me.on('afterrender', function () {
                        Proxmod.guard('microvm hardware afterrender', function () {
                            var store = me.getStore();
                            if (!store) {
                                return;
                            }
                            store.on('load', applyMicrovmFilter);
                            store.on('datachanged', applyMicrovmFilter);
                            applyMicrovmFilter();
                        });
                    });
                });
            },
        });
    }

    // ── 5. Machine edit dialog ──────────────────────────────────────

    if (Ext.ClassManager.get('PVE.qemu.MachineEdit')) {
        Ext.define('PveMicrovm.MachineEditOverride', {
            override: 'PVE.qemu.MachineEdit',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm machine edit', function () {
                    me.on('afterrender', function () {
                        Proxmod.guard('microvm machine edit afterrender', function () {
                            var machineCombo = me.down('[name=machine]');
                            if (!machineCombo) {
                                return;
                            }

                            var checkMicrovm = function () {
                                Proxmod.guard('microvm machine edit change', function () {
                                    if (machineCombo.getValue() !== 'microvm') {
                                        return;
                                    }
                                    Ext.Array.each(me.query('[name=viommu]'), function (f) {
                                        f.setHidden(true);
                                        f.setDisabled(true);
                                    });
                                    var vf = me.down('[name=version]');
                                    if (vf) {
                                        vf.setHidden(true);
                                        vf.setDisabled(true);
                                    }
                                });
                            };

                            machineCombo.on('change', checkMicrovm);
                            checkMicrovm();
                        });
                    });
                });
            },
        });
    }

    // ── 6. Guest config panel: xterm.js console and a title chip ────

    if (Ext.ClassManager.get('PVE.qemu.Config')) {
        Ext.define('PveMicrovm.QemuConfigOverride', {
            override: 'PVE.qemu.Config',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm qemu config', function () {
                    me.on('afterrender', function () {
                        Proxmod.guard('microvm qemu config afterrender', function () {
                            var sel = me.pveSelNode && me.pveSelNode.data;
                            var vmid = sel && sel.vmid;
                            var node = sel && sel.node;
                            if (!vmid || !node) {
                                return;
                            }

                            Proxmox.Utils.API2Request({
                                url: '/nodes/' + node + '/qemu/' + vmid + '/config',
                                method: 'GET',
                                success: function (response) {
                                    Proxmod.guard('microvm qemu config decorate', function () {
                                        var conf = response.result && response.result.data;
                                        if (!isMicrovmConfig(conf) || me.isDestroyed) {
                                            return;
                                        }

                                        // microvm has no display device, so
                                        // noVNC has nothing to attach to.
                                        // Rebuild the tab in xterm.js mode.
                                        var consoleTab = me.down('#console');
                                        var tabPanel = consoleTab && consoleTab.ownerCt;
                                        var tabIdx = tabPanel
                                            ? tabPanel.items.indexOf(consoleTab)
                                            : -1;
                                        if (tabPanel && tabIdx >= 0) {
                                            tabPanel.remove(consoleTab, true);
                                            tabPanel.insert(tabIdx, {
                                                title: gettext('Console'),
                                                itemId: 'console',
                                                iconCls: 'fa fa-bolt',
                                                xtype: 'pveNoVncConsole',
                                                vmid: vmid,
                                                consoleType: 'kvm',
                                                nodename: node,
                                                xtermjs: true,
                                            });
                                        }

                                        var addChip = function (cmp) {
                                            if (!cmp || !cmp.getEl) {
                                                return;
                                            }
                                            var el = cmp.getEl();
                                            if (!el || !el.dom) {
                                                return;
                                            }
                                            if (el.dom.querySelector('.proxmod-microvm-chip')) {
                                                return;
                                            }
                                            var chip = document.createElement('span');
                                            chip.className = 'proxmod-microvm-chip';
                                            chip.textContent = '⚡ microvm';
                                            el.dom.appendChild(chip);
                                        };

                                        addChip(me.down('title') || me.getHeader());
                                        addChip(me.down('[xtype=pveGuestStatusBar]')
                                            || me.down('[cls~=pve-guest-status-bar]'));
                                    });
                                },
                            });
                        });
                    });
                });
            },
        });
    }

    // ── 7. Guest summary banner ─────────────────────────────────────
    //
    // The class is PVE.guest.Summary (xtype pveGuestSummary), shared by qemu
    // and lxc — there is no PVE.qemu.Summary and there never has been, so the
    // override this replaces was targeting a class that does not exist and
    // the banner has never once rendered.

    if (Ext.ClassManager.get('PVE.guest.Summary')) {
        Ext.define('PveMicrovm.GuestSummaryOverride', {
            override: 'PVE.guest.Summary',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm summary', function () {
                    var info = me.pveSelNode && me.pveSelNode.data;
                    if (!info || info.type !== 'qemu' || !hasMicrovmTag(info)) {
                        return;
                    }

                    me.on('afterrender', function () {
                        Proxmod.guard('microvm summary afterrender', function () {
                            var el = me.getEl();
                            if (!el || !el.dom
                                || el.dom.querySelector('.proxmod-microvm-banner')) {
                                return;
                            }
                            var banner = document.createElement('div');
                            banner.className = 'proxmod-microvm-banner';
                            banner.innerHTML = '<i class="fa fa-bolt"></i> '
                                + 'QEMU microvm — lightweight KVM-isolated VM'
                                + ' with direct kernel boot';
                            el.dom.insertBefore(banner, el.dom.firstChild);
                        });
                    });
                });
            },
        });
    }

    // ── 8. Options panel ────────────────────────────────────────────

    if (Ext.ClassManager.get('PVE.qemu.Options')) {
        Ext.define('PveMicrovm.OptionsOverride', {
            override: 'PVE.qemu.Options',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm options', function () {
                    me.on('afterrender', function () {
                        Proxmod.guard('microvm options afterrender', function () {
                            var store = me.getStore();
                            if (!store) {
                                return;
                            }

                            store.on('load', function () {
                                Proxmod.guard('microvm options load', function () {
                                    var machineRec = store.findRecord('key', 'machine');
                                    if (!machineRec) {
                                        return;
                                    }
                                    var machineVal = machineRec.get('value') || '';
                                    if (String(machineVal).indexOf('microvm') < 0) {
                                        return;
                                    }

                                    var unsupported = ['bios', 'tablet', 'hotplug'];
                                    store.each(function (rec) {
                                        if (!Ext.Array.contains(unsupported, rec.get('key'))) {
                                            return;
                                        }
                                        var value = String(rec.get('value'));
                                        if (value.indexOf('(n/a for microvm)') >= 0) {
                                            return;
                                        }
                                        rec.set('value', value + ' (n/a for microvm)');
                                    });
                                });
                            });
                        });
                    });
                });
            },
        });
    }

    // ── 9. Guest context menu ───────────────────────────────────────

    if (Ext.ClassManager.get('PVE.qemu.CmdMenu')) {
        Ext.define('PveMicrovm.CmdMenuOverride', {
            override: 'PVE.qemu.CmdMenu',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm guest menu', function () {
                    var info = me.pveSelNode && me.pveSelNode.data;
                    if (!info || !hasMicrovmTag(info)) {
                        return;
                    }

                    me.add({ xtype: 'menuseparator' });

                    if (info.status === 'running') {
                        me.add({
                            text: '⚡ ' + gettext('Serial Console'),
                            iconCls: 'fa fa-terminal',
                            handler: function () {
                                Proxmod.guard('microvm serial console', function () {
                                    PVE.Utils.openDefaultConsoleWindow({
                                        vmid: info.vmid,
                                        nodename: info.node,
                                        vmname: info.name,
                                        type: 'kvm',
                                        xtermjs: true,
                                    }, 'html5',
                                    '/nodes/' + info.node + '/qemu/' + info.vmid + '/termproxy');
                                });
                            },
                        });
                    }

                    if (info.template) {
                        me.add({
                            text: '⚡ ' + gettext('Clone'),
                            iconCls: 'fa fa-bolt',
                            handler: function () {
                                Proxmod.guard('microvm clone', function () {
                                    Ext.create('PVE.window.Clone', {
                                        nodename: info.node,
                                        vmid: info.vmid,
                                        isTemplate: true,
                                        type: 'qemu',
                                    }).show();
                                });
                            },
                        });
                    }
                });
            },
        });
    }

    // ── 10. Resource tree context menu for microvm templates ────────

    if (Ext.ClassManager.get('PVE.tree.ResourceTree')) {
        Ext.define('PveMicrovm.ResourceTreeOverride', {
            override: 'PVE.tree.ResourceTree',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm resource tree', function () {
                    me.on('itemcontextmenu', function (treeView, record, item, index, e) {
                        Proxmod.guard('microvm tree context menu', function () {
                            if (!record || record.data.type !== 'qemu') {
                                return;
                            }
                            if (!hasMicrovmTag(record.data) || !record.data.template) {
                                return;
                            }

                            e.stopEvent();

                            var vmid = record.data.vmid;
                            var node = record.data.node;

                            Ext.create('Ext.menu.Menu', {
                                items: [
                                    {
                                        text: '⚡ ' + gettext('Clone'),
                                        iconCls: 'fa fa-bolt',
                                        handler: function () {
                                            Proxmod.guard('microvm tree clone', function () {
                                                Ext.create('PVE.window.Clone', {
                                                    nodename: node,
                                                    vmid: vmid,
                                                    isTemplate: true,
                                                    type: 'qemu',
                                                }).show();
                                            });
                                        },
                                    },
                                    {
                                        text: gettext('Open Template'),
                                        iconCls: 'fa fa-cog',
                                        handler: function () {
                                            Proxmod.guard('microvm tree open', function () {
                                                me.selectById('qemu/' + vmid);
                                            });
                                        },
                                    },
                                ],
                            }).showAt(e.getXY());
                        });
                    });
                });
            },
        });
    }

    // ── 11. Console: xterm.js for microvm guests ────────────────────

    function isMicrovmVmid(vmid) {
        var rstore = PVE.data && PVE.data.ResourceStore;
        if (rstore) {
            var rec = rstore.findRecord('vmid', vmid);
            if (rec && hasMicrovmTag(rec.data)) {
                return true;
            }
        }

        var trees = Ext.ComponentQuery.query('pveResourceTree');
        if (trees && trees.length > 0) {
            var store = trees[0].getStore();
            if (store) {
                var node = store.findNode('vmid', vmid);
                if (node && hasMicrovmTag(node.data)) {
                    return true;
                }
            }
        }

        return false;
    }

    if (PVE.Utils && PVE.Utils.openDefaultConsoleWindow) {
        var origOpenDefault = PVE.Utils.openDefaultConsoleWindow;
        PVE.Utils.openDefaultConsoleWindow =
            function (consoles, consoleType, vmid, nodename, vmname, cmd) {
                var handled = Proxmod.guard('microvm default console', function () {
                    if (consoleType !== 'kvm' || !vmid || !isMicrovmVmid(vmid)) {
                        return false;
                    }
                    PVE.Utils.openConsoleWindow(
                        'xtermjs', consoleType, vmid, nodename, vmname, cmd);
                    return true;
                });

                if (handled) {
                    return undefined;
                }
                return origOpenDefault.call(
                    this, consoles, consoleType, vmid, nodename, vmname, cmd);
            };
    }

    if (Ext.ClassManager.get('PVE.button.ConsoleButton')) {
        Ext.define('PveMicrovm.ConsoleButtonOverride', {
            override: 'PVE.button.ConsoleButton',

            handler: function () {
                var me = this;

                var handled = Proxmod.guard('microvm console button', function () {
                    if (me.consoleType !== 'kvm' || !me.vmid || !isMicrovmVmid(me.vmid)) {
                        return false;
                    }
                    Proxmox.Utils.openXtermJsViewer(
                        'kvm', me.vmid, me.nodename, me.consoleName, me.cmd);
                    return true;
                });

                if (handled) {
                    return undefined;
                }
                return me.callParent(arguments);
            },
        });
    }

    // ── 12. "Create µVM" in the header toolbar ──────────────────────
    //
    // Ext.onReady is not usable here: proxmod's script tag sits immediately
    // before the inline block that registers PVE's own ready handler, so our
    // handler would run first and the workspace would not exist yet.
    // PVE.StdWorkspace is the thing that builds the header, so overriding it
    // puts the button in at exactly the right moment and removes the polling
    // loop this used to need.

    if (Ext.ClassManager.get('PVE.StdWorkspace')) {
        Ext.define('PveMicrovm.StdWorkspaceOverride', {
            override: 'PVE.StdWorkspace',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm header button', function () {
                    me.on('afterrender', function () {
                        Proxmod.guard('microvm header button insert', function () {
                            var createVMBtn = null;
                            Ext.Array.each(me.query('button'), function (btn) {
                                if (btn.text === gettext('Create VM')
                                    && String(btn.iconCls || '').indexOf('fa-desktop') >= 0) {
                                    createVMBtn = btn;
                                    return false;
                                }
                                return true;
                            });

                            var parent = createVMBtn && createVMBtn.ownerCt;
                            if (!parent) {
                                Proxmod.log.debug(
                                    'microvm: no Create VM button found; header button skipped');
                                return;
                            }

                            var caps = Ext.state.Manager.get('GuiCap') || {};
                            var vmCaps = caps.vms || {};

                            var btn = Ext.createWidget('button', {
                                pack: 'end',
                                margin: '3 5 0 0',
                                baseCls: 'x-btn',
                                iconCls: 'fa fa-bolt proxmod-microvm-btn',
                                text: gettext('Create') + ' µVM',
                                disabled: !vmCaps['VM.Allocate'],
                                handler: function () {
                                    openCreateWindow();
                                },
                            });

                            parent.insert(parent.items.indexOf(createVMBtn) + 1, btn);
                        });
                    });
                });
            },
        });
    }

    // ── 13. "Create µVM" in the node context menu ───────────────────

    if (Ext.ClassManager.get('PVE.node.CmdMenu')) {
        Ext.define('PveMicrovm.NodeCmdMenuOverride', {
            override: 'PVE.node.CmdMenu',

            initComponent: function () {
                var me = this;

                me.callParent();

                Proxmod.guard('microvm node menu', function () {
                    var nodename = me.nodename;
                    var createVMIdx = -1;

                    me.items.each(function (item, idx) {
                        if (item.itemId === 'createvm') {
                            createVMIdx = idx;
                            return false;
                        }
                        return true;
                    });

                    if (createVMIdx < 0) {
                        return;
                    }

                    me.insert(createVMIdx + 1, {
                        text: gettext('Create') + ' µVM',
                        iconCls: 'fa fa-bolt',
                        handler: function () {
                            openCreateWindow(nodename);
                        },
                    });
                });
            },
        });
    }

    Proxmod.log.debug('microvm: frontend loaded');
})();
