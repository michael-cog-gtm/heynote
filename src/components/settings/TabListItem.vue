<script>
    export default {
        props: ["tab", "activeTab", "name"],
        emits: ["select", "navigate"],

        computed: {
            isActive() {
                return this.tab === this.activeTab
            },
            tabClass() {
                return "tab-" + this.tab + (this.isActive ? " active" : "")
            },
        },

        methods: {
            focus() {
                this.$refs.button?.focus()
            },

            onKeyDown(event) {
                if (event.key === "ArrowDown") {
                    event.preventDefault()
                    this.$emit("navigate", 1)
                } else if (event.key === "ArrowUp") {
                    event.preventDefault()
                    this.$emit("navigate", -1)
                } else if (event.key === "Home") {
                    event.preventDefault()
                    this.$emit("navigate", "first")
                } else if (event.key === "End") {
                    event.preventDefault()
                    this.$emit("navigate", "last")
                }
            },
        },
    }
</script>

<template>
    <li :class="tabClass" role="presentation">
        <button
            ref="button"
            type="button"
            role="tab"
            :id="'settings-tab-' + tab"
            :aria-selected="isActive"
            :aria-controls="'settings-panel-' + tab"
            @click="$emit('select', tab)"
            @keydown="onKeyDown"
        >{{ name }}</button>
    </li>
</template>

<style scoped lang="sass">
    li
        list-style: none
        button
            display: block
            width: 100%
            padding: 9px 20px
            border: none
            background: transparent
            color: inherit
            font: inherit
            font-size: 13px
            line-height: 1.3
            text-align: left
            user-select: none
            cursor: pointer
            &:hover
                background: #f1f1f1
                +dark-mode
                    background: #292929
            &:focus-visible
                outline: 2px solid var(--highlight-color)
                outline-offset: -2px
        &.active
            button
                background: var(--highlight-color)
                color: #fff
                cursor: default
                +dark-mode
                    // needed for specificity (to not be overridden by :hover in dark mode)
                    background: var(--highlight-color)
                &:focus-visible
                    outline: 2px solid #fff
                    outline-offset: -3px
</style>